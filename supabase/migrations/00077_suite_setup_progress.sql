begin;

create function public.suite_setup_progress(p_product text) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare tid uuid:=public.require_suite_access(p_product);
begin
  case p_product
    when 'purchasing' then return jsonb_build_object(
      'approval',exists(select 1 from purchase_approval_templates where tenant_id=tid),
      'supplier',exists(select 1 from supplier_portal_memberships where tenant_id=tid),
      'invoice',exists(select 1 from supplier_invoices where tenant_id=tid and status in ('approved','exported')));
    when 'analytics' then return jsonb_build_object(
      'report',exists(select 1 from analytics_reports where tenant_id=tid and user_id=auth.uid()),
      'schedule',exists(select 1 from analytics_reports where tenant_id=tid and user_id=auth.uid() and cadence<>'off'),
      'snapshot',exists(select 1 from analytics_report_runs where tenant_id=tid and user_id=auth.uid()));
    when 'commerce' then return jsonb_build_object(
      'catalog',exists(select 1 from commerce_storefronts where tenant_id=tid),
      'terms',exists(select 1 from commerce_account_terms where tenant_id=tid),
      'store',exists(select 1 from woocommerce_sync_accounts a join woocommerce_connections c on c.id=a.connection_id and c.tenant_id=a.tenant_id
        where a.tenant_id=tid and c.enabled and (a.publish_stock or a.publish_fulfillment)));
    when 'pos' then return jsonb_build_object(
      'register',exists(select 1 from pos_registers where tenant_id=tid and is_active),
      'cashier',exists(select 1 from pos_register_operators where tenant_id=tid),
      'terminal',exists(select 1 from pos_terminal_credentials where tenant_id=tid));
    when 'shipping' then return jsonb_build_object(
      'load',exists(select 1 from freight_loads where tenant_id=tid and status<>'cancelled'),
      'carrier',exists(select 1 from freight_ltl_carriers where tenant_id=tid),
      'proof',exists(select 1 from freight_proof_of_delivery where tenant_id=tid));
    when 'manufacturing' then return jsonb_build_object(
      'revision',exists(select 1 from manufacturing_bom_revisions where tenant_id=tid),
      'center',exists(select 1 from manufacturing_work_centers where tenant_id=tid and active),
      'run',exists(select 1 from manufacturing_runs where tenant_id=tid));
    else raise exception 'Unknown add-on';
  end case;
end $$;
revoke all on function public.suite_setup_progress(text) from public,anon,authenticated;
grant execute on function public.suite_setup_progress(text) to authenticated;
commit;
