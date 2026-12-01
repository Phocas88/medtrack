begin;

alter table public.po_lines add column package_snapshot jsonb check (jsonb_typeof(package_snapshot)='object');
alter table public.inventory_package_postings drop constraint inventory_package_postings_operation_check;
alter table public.inventory_package_postings add constraint inventory_package_postings_operation_check
  check (operation in ('receive','ship','opening','return'));

create or replace function public.save_purchase_order(p_id uuid,p_number text,p_header jsonb,p_lines jsonb,p_submit boolean)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid := public.require_warehouse_manager(); oid uuid; subtotal numeric;
  item jsonb; package jsonb; snapshot jsonb; reviewed jsonb:='[]';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'Add between 1 and 500 lines';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_lines) l(product_id uuid,quantity_ordered integer,unit_cost numeric)
    where l.quantity_ordered is null or l.quantity_ordered<=0 or l.unit_cost is null or l.unit_cost<0
      or not exists(select 1 from products where id=l.product_id and tenant_id=tid and not is_archived)) then
    raise exception 'Each line needs an active product, quantity, and unit cost';
  end if;
  select sum(l.quantity_ordered*round(l.unit_cost,4)) into subtotal
    from jsonb_to_recordset(p_lines) l(quantity_ordered integer,unit_cost numeric);
  if p_id is null then
    insert into purchase_orders(tenant_id,po_number,supplier_id,expected_date,location_id,notes,total_amount,created_by,status)
      values(tid,p_number,(p_header->>'supplier_id')::uuid,(p_header->>'expected_date')::date,
        (p_header->>'location_id')::uuid,p_header->>'notes',subtotal,auth.uid(),'draft') returning id into oid;
  else
    update purchase_orders set supplier_id=(p_header->>'supplier_id')::uuid,expected_date=(p_header->>'expected_date')::date,
      location_id=(p_header->>'location_id')::uuid,notes=p_header->>'notes',total_amount=subtotal,updated_at=now()
      where id=p_id and tenant_id=tid and status='draft' returning id into oid;
    if oid is null then raise exception 'Only a draft purchase order can be edited'; end if;
    delete from po_lines where tenant_id=tid and po_id=oid;
  end if;
  for item in select value from jsonb_array_elements(p_lines) loop
    package:=item->'package';
    snapshot:=null;
    if jsonb_typeof(package)='object' then
      snapshot:=invexiqs_internal.resolve_stock_package(tid,(item->>'product_id')::uuid,(package->>'conversion_id')::uuid,
        package->>'quantity',(package->>'factor')::numeric,'purchase');
      if snapshot->>'stock_quantity' is distinct from item->>'quantity_ordered' then raise exception 'Review the package quantity'; end if;
      snapshot:=snapshot||jsonb_build_object('stock_unit_cost',round((item->>'unit_cost')::numeric,4));
    end if;
    reviewed:=reviewed||jsonb_build_array(item||jsonb_build_object('package_snapshot',snapshot));
  end loop;
  insert into po_lines(tenant_id,po_id,product_id,quantity_ordered,unit_cost,notes,package_snapshot)
    select tid,oid,product_id,quantity_ordered,unit_cost,notes,nullif(package_snapshot,'null'::jsonb) from jsonb_to_recordset(reviewed)
      l(product_id uuid,quantity_ordered integer,unit_cost numeric,notes text,package_snapshot jsonb);
  if p_submit then update purchase_orders set status='pending_approval' where id=oid; end if;
  return oid;
end $$;

create or replace function public.receive_purchase_order(p_request_id uuid,p_po_id uuid,p_location_id uuid,p_lines jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid; result jsonb; po purchase_orders; line jsonb; pol po_lines; qty integer; damaged integer; missing integer; follow_up boolean; lotid uuid; target uuid; all_received boolean; locname text;
  package jsonb; snapshot jsonb; snapshots jsonb:='[]'; previous inventory_package_postings;
  inputs jsonb:=jsonb_build_object('po',p_po_id,'location',p_location_id,'lines',p_lines);
begin
  tid:=require_inventory_access();
  if coalesce(public.get_user_role()::text,'') not in ('admin','manager') then raise exception 'Manager required'; end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_request_id::text));
  select * into previous from inventory_package_postings where tenant_id=tid and request_id=p_request_id;
  if found then
    if previous.operation<>'receive' or previous.inputs<>inputs then raise exception 'Receipt request has already been used'; end if;
    return previous.result;
  end if;
  select o.result into result from inventory_operations o where tenant_id=tid and request_id=p_request_id and operation='receive-po';
  if result is not null then
    if result->>'po_id' is distinct from p_po_id::text then raise exception 'Receipt request belongs to another PO'; end if;
    return result;
  end if;
  select * into po from purchase_orders where id=p_po_id and tenant_id=tid for update;
  if not found or po.status not in ('approved','sent','partial') then raise exception 'PO must be approved or sent before receiving'; end if;
  select name into locname from locations where id=p_location_id and tenant_id=tid and is_active;
  if not found then raise exception 'Receiving location required'; end if;
  if p_request_id is null then raise exception 'Receipt request ID required'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)=0 then raise exception 'Receipt lines required'; end if;
  if (select count(distinct value->>'po_line_id') from jsonb_array_elements(p_lines))<>jsonb_array_length(p_lines) then
    raise exception 'Each PO line can only be entered once per receipt';
  end if;
  for line in select value from jsonb_array_elements(p_lines) order by value->>'po_line_id' loop
    select * into pol from po_lines where id=(line->>'po_line_id')::uuid and po_id=po.id and tenant_id=tid for update;
    if not found then raise exception 'PO line not found'; end if;
    qty:=(line->>'quantity_to_receive')::integer;
    package:=line->'package';
    if jsonb_typeof(package)='object' then
      snapshot:=invexiqs_internal.resolve_stock_package(tid,pol.product_id,(package->>'conversion_id')::uuid,
        package->>'quantity',(package->>'factor')::numeric,'purchase');
      if (snapshot->>'stock_quantity')::integer is distinct from qty then raise exception 'Review the accepted package quantity'; end if;
      snapshots:=snapshots||jsonb_build_array(snapshot||jsonb_build_object('order_line_id',pol.id,'stock_unit_cost',pol.unit_cost));
    end if;
    damaged:=coalesce((line->>'damaged_quantity')::integer,0);
    follow_up:=coalesce((line->>'confirmed_shortage')::boolean,false);
    missing:=pol.quantity_ordered-coalesce(pol.quantity_received,0)-qty-damaged;
    if qty is null or qty<0 or damaged<0 or missing<0 or (qty+damaged=0 and not follow_up) then
      raise exception 'Invalid receipt quantity or overage';
    end if;
    if follow_up and missing=0 then raise exception 'There is no remaining shortage for this line'; end if;
    if qty+damaged>0 and nullif(trim(line->>'lot_number'),'') is null then raise exception 'Lot number required'; end if;
    if damaged>0 or follow_up then
      insert into public.po_receiving_discrepancies(
        tenant_id,po_id,po_line_id,request_id,recorded_by,ordered_quantity,previously_received,
        usable_quantity,damaged_quantity,remaining_quantity,confirmed_shortage,lot_number,note
      ) values (
        tid,po.id,pol.id,p_request_id,auth.uid(),pol.quantity_ordered,coalesce(pol.quantity_received,0),
        qty,damaged,missing,follow_up,nullif(trim(line->>'lot_number'),''),nullif(trim(line->>'discrepancy_note'),'')
      );
    end if;
    update po_lines set quantity_received=coalesce(quantity_received,0)+qty+damaged where id=pol.id;
    if qty=0 then continue; end if;
    if exists(select 1 from products where id=pol.product_id and is_serial_tracked) then raise exception 'Serial-tracked PO receiving requires individual serial capture'; end if;
    insert into lots(tenant_id,product_id,lot_number,quantity_on_hand,expiration_date,supplier_id,cost_at_receipt,location_id,location)
    values(tid,pol.product_id,line->>'lot_number',qty,nullif(line->>'expiration_date','')::date,po.supplier_id,pol.unit_cost,p_location_id,locname) returning id into lotid;
    insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
    values(tid,pol.product_id,lotid,auth.uid(),qty,'receive','PO received',po.po_number);
    select bin_id into target from product_bin_assignments where tenant_id=tid and product_id=pol.product_id and bin_role='primary' and is_active order by created_at limit 1;
    insert into scan_tasks(tenant_id,task_type,status,title,assigned_by,location_id,product_id,lot_id,target_bin_id,requested_quantity)
    values(tid,'putaway','pending','Put away lot '||(line->>'lot_number'),auth.uid(),p_location_id,pol.product_id,lotid,target,qty);
  end loop;
  select bool_and(quantity_received>=quantity_ordered) into all_received from po_lines where po_id=po.id;
  update purchase_orders set status=case when all_received then 'received'::po_status else 'partial'::po_status end where id=po.id;
  result:=jsonb_build_object('po_id',po.id,'received_lines',jsonb_array_length(p_lines));
  insert into inventory_operations values(tid,p_request_id,'receive-po',result,now());
  if jsonb_array_length(snapshots)>0 then
    insert into inventory_package_postings(tenant_id,request_id,operation,actor_id,inputs,units,result)
      values(tid,p_request_id,'receive',auth.uid(),inputs,snapshots,result);
  end if;
  return result;
end $$;

create or replace function public.process_return(p_request_id uuid,p_return jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare tid uuid; result jsonb; rid uuid; line jsonb; lot lots; prod products; qty integer; direction integer; disposition text;
  rtype return_type; credit numeric:=0; returned_number text; remaining integer; b bin_inventory;
  package jsonb; snapshot jsonb; snapshots jsonb:='[]'; previous inventory_package_postings;
begin
  tid:=require_inventory_access();
  if public.get_user_role() not in ('admin','manager') then raise exception 'Manager required'; end if;
  perform pg_advisory_xact_lock(hashtext(tid::text||p_request_id::text));
  select * into previous from inventory_package_postings where tenant_id=tid and request_id=p_request_id;
  if found then
    if previous.operation<>'return' or previous.inputs<>p_return then raise exception 'Return request has already been used'; end if;
    return previous.result;
  end if;
  select o.result into result from inventory_operations o where tenant_id=tid and request_id=p_request_id and operation='return';
  if result is not null then return result; end if;
  rtype:=(p_return->>'return_type')::return_type;
  if rtype='customer_return' and not exists(select 1 from customers where id=(p_return->>'customer_id')::uuid and tenant_id=tid) then raise exception 'Customer required'; end if;
  if rtype='supplier_rma' and not exists(select 1 from suppliers where id=(p_return->>'supplier_id')::uuid and tenant_id=tid) then raise exception 'Supplier required'; end if;
  if jsonb_typeof(p_return->'lines') is distinct from 'array' or jsonb_array_length(p_return->'lines')=0 then raise exception 'Return lines required'; end if;
  returned_number:='RET-'||p_request_id::text;
  insert into returns(tenant_id,return_number,return_type,status,customer_id,supplier_id,reason,created_by,inspected_by,inspected_at)
  values(tid,returned_number,rtype,'completed',case when rtype='customer_return' then (p_return->>'customer_id')::uuid end,
    case when rtype='supplier_rma' then (p_return->>'supplier_id')::uuid end,p_return->>'reason',auth.uid(),auth.uid(),now()) returning id into rid;
  for line in select value from jsonb_array_elements(p_return->'lines') order by value->>'lot_id' loop
    qty:=(line->>'quantity')::integer; disposition:=line->>'disposition';
    if qty is null or qty<=0 or disposition not in ('restock','quarantine','destroy','return_to_supplier') then raise exception 'Invalid return line'; end if;
    select * into lot from lots where id=nullif(line->>'lot_id','')::uuid and tenant_id=tid and product_id=(line->>'product_id')::uuid for update;
    if not found then raise exception 'Select the matching product lot'; end if;
    package:=line->'package';
    if jsonb_typeof(package)='object' then
      snapshot:=invexiqs_internal.resolve_stock_package(tid,lot.product_id,(package->>'conversion_id')::uuid,
        package->>'quantity',(package->>'factor')::numeric,case when rtype='supplier_rma' then 'purchase' else 'ship' end);
      if (snapshot->>'stock_quantity')::integer is distinct from qty then raise exception 'Review the return package quantity'; end if;
      snapshots:=snapshots||jsonb_build_array(snapshot||jsonb_build_object('lot_id',lot.id,'disposition',disposition));
    end if;
    select * into prod from products where id=lot.product_id and tenant_id=tid;
    if prod.is_serial_tracked then raise exception 'Serial-tracked returns require individual serial inspection'; end if;
    if rtype='supplier_rma' and disposition not in ('return_to_supplier','destroy') then raise exception 'Choose supplier return or destruction for an RMA'; end if;
    if rtype='customer_return' and disposition='return_to_supplier' then raise exception 'Create a supplier RMA separately'; end if;
    credit:=credit+qty*case when rtype='supplier_rma' then lot.cost_at_receipt else prod.price end;
    direction:=case when rtype='supplier_rma' then -1 when disposition='destroy' then 0 else 1 end;
    if lot.quantity_on_hand+direction*qty<0 then raise exception 'Return exceeds available lot quantity'; end if;
    insert into return_lines(tenant_id,return_id,product_id,lot_id,quantity,disposition,reason)
    values(tid,rid,prod.id,lot.id,qty,disposition::return_disposition,line->>'reason');
    update lots set quantity_on_hand=quantity_on_hand+direction*qty,
      status=case when direction=1 and status='depleted' then case when expiration_date<current_date then 'expired'::lot_status else 'active'::lot_status end else status end where id=lot.id;
    if direction=-1 then
      remaining:=qty;
      for b in select * from bin_inventory where tenant_id=tid and lot_id=lot.id order by id for update loop
        exit when remaining=0;
        update bin_inventory set quantity=quantity-least(quantity,remaining) where id=b.id;
        remaining:=remaining-least(b.quantity,remaining);
      end loop;
    end if;
    if disposition='quarantine' then
      insert into quarantine_holds(tenant_id,lot_id,product_id,quantity,reason,held_by)
      values(tid,lot.id,prod.id,qty,coalesce(nullif(p_return->>'reason',''),'Return inspection'),auth.uid());
    end if;
    insert into stock_movements(tenant_id,product_id,lot_id,user_id,quantity,movement_type,reason,reference_number)
    values(tid,prod.id,lot.id,auth.uid(),direction*qty,'return','Return: '||disposition,returned_number);
  end loop;
  update returns set credit_amount=credit where id=rid;
  result:=jsonb_build_object('return_id',rid,'return_number',returned_number,'credit_amount',credit);
  insert into inventory_operations values(tid,p_request_id,'return',result,now());
  if jsonb_array_length(snapshots)>0 then
    insert into inventory_package_postings(tenant_id,request_id,operation,actor_id,inputs,units,result)
      values(tid,p_request_id,'return',auth.uid(),p_return,snapshots,result);
  end if;
  return result;
end $$;

commit;
