'use client';

import { useEffect, useState, useCallback } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/components/providers/auth-provider';
import { PageHeader } from '@/components/ui/page-header';
import { DataTable, type Column } from '@/components/ui/data-table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Plus, Play, Trash2, AlertTriangle } from 'lucide-react';
import { formatDateTime, formatNumber } from '@/lib/format';
import { toast } from 'sonner';
import type { Kit, KitComponent, KitAssembly, Product } from '@/types/database';

interface KitWithDetails extends Kit {
  product?: Product;
  components?: (KitComponent & { product?: Product })[];
}

interface ComponentStock {
  component: KitComponent & { product?: Product };
  available: number;
  required: number;
  sufficient: boolean;
}

export default function KittingPage() {
  const { user, tenantId } = useAuth();
  const [kits, setKits] = useState<KitWithDetails[]>([]);
  const [assemblies, setAssemblies] = useState<(KitAssembly & { kit?: Kit })[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  // Kit dialog
  const [kitDialogOpen, setKitDialogOpen] = useState(false);
  const [kitName, setKitName] = useState('');
  const [kitDescription, setKitDescription] = useState('');
  const [kitProductId, setKitProductId] = useState('');
  const [kitComponents, setKitComponents] = useState<{ product_id: string; quantity: number }[]>([]);
  const [editKit, setEditKit] = useState<KitWithDetails | null>(null);

  // Assembly dialog
  const [assemblyDialogOpen, setAssemblyDialogOpen] = useState(false);
  const [assemblyKitId, setAssemblyKitId] = useState('');
  const [assemblyQty, setAssemblyQty] = useState('1');
  const [assemblyNotes, setAssemblyNotes] = useState('');
  const [componentStocks, setComponentStocks] = useState<ComponentStock[]>([]);
  const [checkingStock, setCheckingStock] = useState(false);

  const [saving, setSaving] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const loadData = useCallback(async () => {
    if (!tenantId) return;
    const supabase = createClient();

    const [kitRes, assemblyRes, prodRes] = await Promise.all([
      supabase
        .from('kits')
        .select('*, product:products(*), components:kit_components(*, product:products(*))')
        .eq('tenant_id', tenantId)
        .order('name'),
      supabase
        .from('kit_assemblies')
        .select('*, kit:kits(*)')
        .eq('tenant_id', tenantId)
        .order('assembled_at', { ascending: false })
        .limit(50),
      supabase
        .from('products')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('is_archived', false)
        .order('name'),
    ]);

    setKits(kitRes.data || []);
    setAssemblies(assemblyRes.data || []);
    setProducts(prodRes.data || []);
    setLoading(false);
  }, [tenantId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Kit dialog handlers
  function openKitDialog(kit?: KitWithDetails) {
    if (kit) {
      setEditKit(kit);
      setKitName(kit.name);
      setKitDescription(kit.description || '');
      setKitProductId(kit.product_id);
      setKitComponents(
        (kit.components || []).map((c) => ({
          product_id: c.component_product_id,
          quantity: c.quantity,
        }))
      );
    } else {
      setEditKit(null);
      setKitName('');
      setKitDescription('');
      setKitProductId('');
      setKitComponents([]);
    }
    setKitDialogOpen(true);
  }

  function addComponent() {
    setKitComponents([...kitComponents, { product_id: '', quantity: 1 }]);
  }

  function removeComponent(index: number) {
    setKitComponents(kitComponents.filter((_, i) => i !== index));
  }

  function updateComponent(index: number, field: 'product_id' | 'quantity', value: string | number) {
    const updated = [...kitComponents];
    if (field === 'quantity') {
      updated[index].quantity = Number(value);
    } else {
      updated[index].product_id = value as string;
    }
    setKitComponents(updated);
  }

  async function saveKit() {
    if (!tenantId || !kitName || !kitProductId) {
      toast.error('Kit name and product are required');
      return;
    }
    if (kitComponents.length === 0 || kitComponents.some((c) => !c.product_id || c.quantity <= 0)) {
      toast.error('Add at least one valid component');
      return;
    }

    setSaving(true);
    const supabase = createClient();

    if (editKit) {
      // Update kit
      const { error } = await supabase
        .from('kits')
        .update({ name: kitName, description: kitDescription || null, product_id: kitProductId })
        .eq('id', editKit.id);

      if (error) { toast.error('Failed to update kit'); setSaving(false); return; }

      // Delete old components and re-insert
      await supabase.from('kit_components').delete().eq('kit_id', editKit.id);
      await supabase.from('kit_components').insert(
        kitComponents.map((c) => ({
          tenant_id: tenantId,
          kit_id: editKit.id,
          component_product_id: c.product_id,
          quantity: c.quantity,
        }))
      );

      toast.success('Kit updated');
    } else {
      // Create kit
      const { data: newKit, error } = await supabase
        .from('kits')
        .insert({
          tenant_id: tenantId,
          name: kitName,
          description: kitDescription || null,
          product_id: kitProductId,
          is_active: true,
        })
        .select()
        .single();

      if (error || !newKit) { toast.error('Failed to create kit'); setSaving(false); return; }

      await supabase.from('kit_components').insert(
        kitComponents.map((c) => ({
          tenant_id: tenantId,
          kit_id: newKit.id,
          component_product_id: c.product_id,
          quantity: c.quantity,
        }))
      );

      toast.success('Kit created');
    }

    setSaving(false);
    setKitDialogOpen(false);
    loadData();
  }

  // Assembly dialog handlers
  async function openAssemblyDialog() {
    setAssemblyKitId('');
    setAssemblyQty('1');
    setAssemblyNotes('');
    setComponentStocks([]);
    setAssemblyDialogOpen(true);
  }

  async function checkStock() {
    if (!assemblyKitId || !tenantId) return;
    setCheckingStock(true);

    const kit = kits.find((k) => k.id === assemblyKitId);
    if (!kit || !kit.components) {
      setCheckingStock(false);
      return;
    }

    const supabase = createClient();
    const qty = parseInt(assemblyQty) || 1;
    const stocks: ComponentStock[] = [];

    for (const comp of kit.components) {
      const { data: lots } = await supabase
        .from('lots')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('product_id', comp.component_product_id)
        .eq('status', 'active')
        .gt('quantity_on_hand', 0);

      const totalAvailable = (lots || []).reduce((sum, l) => sum + l.quantity_on_hand, 0);
      const required = comp.quantity * qty;

      stocks.push({
        component: comp,
        available: totalAvailable,
        required,
        sufficient: totalAvailable >= required,
      });
    }

    setComponentStocks(stocks);
    setCheckingStock(false);
  }

  useEffect(() => {
    if (assemblyKitId && assemblyQty) {
      checkStock();
    }
  }, [assemblyKitId, assemblyQty]);

  async function performAssembly() {
    if (!tenantId || !user || !assemblyKitId) return;

    const kit = kits.find((k) => k.id === assemblyKitId);
    if (!kit || !kit.components) return;

    const qty = parseInt(assemblyQty) || 1;
    const allSufficient = componentStocks.every((s) => s.sufficient);

    if (!allSufficient) {
      toast.error('Insufficient stock for one or more components');
      return;
    }

    setSaving(true);
    const supabase = createClient();

    try {
      const { error } = await supabase.rpc('assemble_kit', { p_request_id: requestId, p_kit_id: assemblyKitId, p_quantity: qty, p_notes: assemblyNotes || null });
      if (error) throw error;
      setRequestId(crypto.randomUUID());
      toast.success(`Assembled ${qty}x ${kit.name}`);
      setAssemblyDialogOpen(false);
      loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Assembly failed');
    } finally {
      setSaving(false);
    }
  }

  const kitColumns: Column<KitWithDetails>[] = [
    {
      key: 'name',
      label: 'Kit Name',
      sortable: true,
      render: (row) => (
        <button type="button" className="min-h-11 text-left font-semibold text-primary underline underline-offset-2"
          aria-label={`Edit kit ${row.name}`} onClick={() => openKitDialog(row)}>
          {row.name}
        </button>
      ),
    },
    {
      key: 'product',
      label: 'Product SKU',
      render: (row) => row.product ? `${row.product.sku} - ${row.product.name}` : '—',
    },
    {
      key: 'components',
      label: 'Components',
      render: (row) => (
        <Badge variant="secondary">{row.components?.length || 0} items</Badge>
      ),
    },
    {
      key: 'is_active',
      label: 'Status',
      render: (row) => (
        <Badge variant={row.is_active ? 'default' : 'secondary'}>
          {row.is_active ? 'Active' : 'Inactive'}
        </Badge>
      ),
    },
  ];

  const assemblyColumns: Column<typeof assemblies[0]>[] = [
    {
      key: 'kit',
      label: 'Kit',
      render: (row) => row.kit?.name || '—',
    },
    {
      key: 'quantity_assembled',
      label: 'Quantity',
      sortable: true,
      render: (row) => formatNumber(row.quantity_assembled),
    },
    {
      key: 'lot_number',
      label: 'Lot Number',
    },
    {
      key: 'assembled_at',
      label: 'Assembled',
      sortable: true,
      render: (row) => formatDateTime(row.assembled_at),
    },
    {
      key: 'notes',
      label: 'Notes',
      render: (row) => row.notes || '—',
    },
  ];

  if (loading) {
    return (
      <div className="min-w-0 space-y-6 lg:p-6">
        <PageHeader product="manufacturing" title="Kitting" />
        <div className="text-muted-foreground">Loading kit data...</div>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6 lg:p-6">
      <PageHeader
        product="manufacturing" title="Kitting"
        description="Manage kits and assemble products from components"
        actions={
          <>
            <Button className="min-h-11" variant="outline" onClick={openAssemblyDialog} disabled={kits.length === 0}>
              <Play className="mr-2 h-4 w-4" />
              Assemble Kit
            </Button>
            <Button className="min-h-11" onClick={() => openKitDialog()}>
              <Plus className="mr-2 h-4 w-4" />
              New Kit
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Kits</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable
            data={kits}
            columns={kitColumns}
            searchKey="name"
            searchPlaceholder="Search kits..."
            emptyMessage="No kits configured. Create one to get started."
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Assembly History</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable
            data={assemblies}
            columns={assemblyColumns}
            emptyMessage="No assemblies recorded yet."
          />
        </CardContent>
      </Card>

      {/* Kit Dialog */}
      <Dialog open={kitDialogOpen} onOpenChange={setKitDialogOpen}>
        <DialogContent className="max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-2xl grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl">
          <DialogHeader>
            <DialogTitle>{editKit ? 'Edit' : 'New'} Kit</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="kit-name">Kit Name *</Label>
                <Input id="kit-name" value={kitName} onChange={(e) => setKitName(e.target.value)} placeholder="Kit name" />
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="kit-product">Kit Product *</Label>
                <Select value={kitProductId} onValueChange={setKitProductId}>
                  <SelectTrigger id="kit-product">
                    <SelectValue placeholder="Select product for kit" />
                  </SelectTrigger>
                  <SelectContent>
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.sku} - {p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="kit-description">Description</Label>
              <Input id="kit-description" value={kitDescription} onChange={(e) => setKitDescription(e.target.value)} placeholder="Optional description" />
            </div>

            <Separator />

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-base font-semibold">Components</Label>
                <Button className="min-h-11" variant="outline" size="sm" onClick={addComponent}>
                  <Plus className="mr-1 h-3 w-3" />
                  Add Component
                </Button>
              </div>
              {kitComponents.length === 0 ? (
                <p className="text-sm text-muted-foreground">No components added yet.</p>
              ) : (
                <div className="space-y-2">
                  {kitComponents.map((comp, idx) => (
                    <div key={idx} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2 rounded-md border p-3 sm:grid-cols-[minmax(0,1fr)_6rem_auto]">
                      <div className="col-span-2 min-w-0 space-y-2 sm:col-span-1">
                        <Label htmlFor={`kit-component-product-${idx}`}>Component Product</Label>
                        <Select value={comp.product_id} onValueChange={(v) => updateComponent(idx, 'product_id', v)}>
                          <SelectTrigger id={`kit-component-product-${idx}`}>
                            <SelectValue placeholder="Select product" />
                          </SelectTrigger>
                          <SelectContent>
                            {products
                              .filter((p) => p.id !== kitProductId)
                              .map((p) => (
                                <SelectItem key={p.id} value={p.id}>{p.sku} - {p.name}</SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="min-w-0 space-y-2">
                        <Label htmlFor={`kit-component-quantity-${idx}`}>Quantity</Label>
                        <Input
                          id={`kit-component-quantity-${idx}`}
                          type="number"
                          min="1"
                          value={comp.quantity}
                          onChange={(e) => updateComponent(idx, 'quantity', e.target.value)}
                        />
                      </div>
                      <Button className="size-11" aria-label={`Remove component ${idx + 1}`} variant="ghost" size="icon" onClick={() => removeComponent(idx)}>
                        <Trash2 aria-hidden className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button className="min-h-11" variant="outline" onClick={() => setKitDialogOpen(false)}>Cancel</Button>
            <Button className="min-h-11" onClick={saveKit} disabled={saving}>{saving ? 'Saving...' : 'Save Kit'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Assembly Dialog */}
      <Dialog open={assemblyDialogOpen} onOpenChange={setAssemblyDialogOpen}>
        <DialogContent className="max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-2xl grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-xl">
          <DialogHeader>
            <DialogTitle>Assemble Kit</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-2">
                <Label htmlFor="assembly-kit">Select Kit *</Label>
                <Select value={assemblyKitId} onValueChange={setAssemblyKitId}>
                  <SelectTrigger id="assembly-kit">
                    <SelectValue placeholder="Select kit" />
                  </SelectTrigger>
                  <SelectContent>
                    {kits.filter((k) => k.is_active).map((k) => (
                      <SelectItem key={k.id} value={k.id}>{k.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="assembly-quantity">Quantity *</Label>
                <Input
                  id="assembly-quantity"
                  type="number"
                  min="1"
                  value={assemblyQty}
                  onChange={(e) => setAssemblyQty(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="assembly-notes">Notes</Label>
              <Textarea
                id="assembly-notes"
                value={assemblyNotes}
                onChange={(e) => setAssemblyNotes(e.target.value)}
                placeholder="Optional assembly notes"
                rows={2}
              />
            </div>

            {assemblyKitId && (
              <>
                <Separator />
                <div className="space-y-2">
                  <h3 className="text-base font-semibold">Required Components</h3>
                  {checkingStock ? (
                    <p className="text-sm text-muted-foreground">Checking stock...</p>
                  ) : (
                    <ul className="divide-y rounded-md border">
                      {componentStocks.map(({ component, required, available, sufficient }) => (
                        <li key={component.id} className="grid items-start gap-2 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-center">
                          <p className="break-words font-medium">
                            {component.product ? `${component.product.sku} - ${component.product.name}` : '—'}
                          </p>
                          <dl className="grid grid-cols-2 gap-2 tabular-nums">
                            <div>
                              <dt className="text-muted-foreground">Required</dt>
                              <dd>{formatNumber(required)}</dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Available</dt>
                              <dd>{formatNumber(available)}</dd>
                            </div>
                          </dl>
                          <div>
                            {sufficient ? (
                              <Badge variant="default">In Stock</Badge>
                            ) : (
                              <Badge variant="destructive">
                                <AlertTriangle aria-hidden className="mr-1 h-3 w-3" />
                                Short {formatNumber(required - available)}
                              </Badge>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </div>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button className="min-h-11" variant="outline" onClick={() => setAssemblyDialogOpen(false)}>Cancel</Button>
            <Button
              className="min-h-11"
              onClick={performAssembly}
              disabled={saving || !assemblyKitId || componentStocks.some((s) => !s.sufficient)}
            >
              {saving ? 'Assembling...' : 'Assemble'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
