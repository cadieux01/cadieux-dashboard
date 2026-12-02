import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, X, UserPlus, ShoppingCart } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import Modal from '../components/Modal'
import FormField from '../components/FormField'
import UnitWheel from '../components/UnitWheel'
import RefreshButton from '../components/RefreshButton'
import RefreshStatus from '../components/RefreshStatus'
import useRefreshable from '../lib/useRefreshable'
import { logAuditEvent } from '../lib/audit'
import { formatDateDDMMYY } from '../lib/date'
import { demoBlock, demoPartnerSales } from '../lib/demoData'
import { listMyAssignments, listMyRequests } from '../lib/partnerWorkflow'
import { recordPartnerSale } from '../lib/partnerInventory'
import { getPriceSettings, priceMapOf } from '../lib/priceSettings'
import PartnerUnsold from '../components/PartnerUnsold'
import PartnerPayments from '../components/PartnerPayments'
import { PageDescription } from '../components/PageHeader'
import { shelfInfo } from '../lib/shelfLife'
import { getShelfLife, getBatchFreshnessMap } from '../lib/batches'
import { SHELF_LIFE_FALLBACK } from '../lib/stockVariants'

// 10-digit phone required for buyer capture on every sale form.
const PHONE_RE = /^\d{10}$/

const QUICK_SALE_DEFAULTS = {
  mg_units: 0,
  plain_units: 0,
  customer_name: '',
  customer_phone: '',
  buyer_location: '',
}

// Prices are read at mount from logistics.price_settings — no hardcoded ₹ here.
// `name` + `short` are UI labels only; unit_price arrives via the `prices` state.
const VARIANTS = {
  multigrain: { name: 'Multi-Grain High Protein Bread', short: 'Multigrain' },
  plain: { name: 'Plain High Protein Bread', short: 'Plain' },
}

// A fresh, empty "Add Customer" form. Supports selecting BOTH variants on one
// entry: mg_selected/pl_selected toggle the chips, mg_units/pl_units hold each
// variant's count. On submit we write one sales row per selected variant
// (see handleSaveCustomer) so existing per-variant reporting stays correct.
const emptyCustomerForm = () => ({
  buyer_name: '',
  buyer_contact: '',
  buyer_location: '',
  mg_selected: false,
  pl_selected: false,
  mg_units: '',
  pl_units: '',
  purchase_date: new Date().toISOString().split('T')[0],
  notes: '',
  picture_file: null,
})

// Resolve a stored variant (by key or by saved name) back to its definition.
const variantFromSale = (sale) => {
  if (!sale) return null
  if (sale.product_variant && VARIANTS[sale.product_variant]) return VARIANTS[sale.product_variant]
  const byName = Object.values(VARIANTS).find((v) => v.name === sale.product_variant)
  if (byName) return byName
  return null
}

// Per-sale revenue: uses the unit price stored at time of sale. Never
// fabricates a price for a row that has none — legacy/null rows contribute 0.
const saleRevenue = (sale) => {
  const units = sale.units_sold || 0
  const price = Number(sale.unit_price) || 0
  return units * price
}

export default function PartnerDashboard() {
  const { profile, isDemo, refreshProfile } = useAuth()
  const [loading, setLoading] = useState(true)
  const [sales, setSales] = useState([])
  const [assignments, setAssignments] = useState([])
  // Shelf life per variant from logistics.shelf_life_settings, and the
  // authoritative expiry_at of every batch these rows came off. The batch
  // expiry wins; the settings map only covers rows with no batch_id.
  const [shelf, setShelf] = useState({})
  const [batchMap, setBatchMap] = useState({})
  const [requests, setRequests] = useState([])
  const [trainerId, setTrainerId] = useState(null)
  const initialLoadDoneRef = useRef(false)
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false)
  const [isQRModalOpen, setIsQRModalOpen] = useState(false)
  const [qrImageUrl, setQrImageUrl] = useState(null)
  const [editingSaleId, setEditingSaleId] = useState(null)
  const [customerFormData, setCustomerFormData] = useState(emptyCustomerForm())
  const [formErrors, setFormErrors] = useState({})
  const [isDateEditable, setIsDateEditable] = useState(false)
  const [isFabExpanded, setIsFabExpanded] = useState(false)
  const [isQuickSaleOpen, setIsQuickSaleOpen] = useState(false)
  const [quickSaleData, setQuickSaleData] = useState(QUICK_SALE_DEFAULTS)
  const [quickToast, setQuickToast] = useState(null)
  const [savedToast, setSavedToast] = useState(null)
  // Live unit prices from logistics.price_settings. Loaded once at mount so
  // that DISPLAYED price === CHARGED price for the length of this session.
  // Sell buttons stay disabled until this resolves.
  const [prices, setPrices] = useState(null)
  // Live Home: auto-refetch on focus/visibility + a short poll so an accepted
  // request or a changed assignment status from an agent shows up on its own,
  // without a manual reload (Supabase realtime is not enabled on the logistics
  // tables, so we poll). Also re-reads the profile each tick for live name/phone.
  const { refresh, refreshing, lastUpdated, pullDistance } = useRefreshable(
    () => fetchTrainerAndSales(),
    { auto: true, intervalMs: 8000 },
  )

  const mgPrice = prices?.multigrain ?? 0
  const plPrice = prices?.plain ?? 0

  const mgUnits = parseInt(customerFormData.mg_units) || 0
  const plUnits = parseInt(customerFormData.pl_units) || 0
  const previewRevenue =
    (customerFormData.mg_selected ? mgUnits * mgPrice : 0) +
    (customerFormData.pl_selected ? plUnits * plPrice : 0)

  const quickMgUnits = parseInt(quickSaleData.mg_units) || 0
  const quickPlUnits = parseInt(quickSaleData.plain_units) || 0
  const quickTotal = quickMgUnits * mgPrice + quickPlUnits * plPrice
  const quickPhone = quickSaleData.customer_phone.trim()
  // Buyer contact is REQUIRED on every sale form — must be exactly 10 digits.
  const quickPhoneValid = PHONE_RE.test(quickPhone)
  const quickNameValid = quickSaleData.customer_name.trim().length > 0

  const closeQuickSale = () => {
    setIsQuickSaleOpen(false)
    setQuickSaleData(QUICK_SALE_DEFAULTS)
  }

  const validateCustomerForm = () => {
    const errors = {}
    if (customerFormData.buyer_name.trim().length < 2) {
      errors.buyer_name = 'Name must be at least 2 characters.'
    }
    const contact = customerFormData.buyer_contact.trim()
    if (!contact) {
      errors.buyer_contact = 'Customer phone is required.'
    } else if (!PHONE_RE.test(contact)) {
      errors.buyer_contact = 'Enter a valid 10-digit number.'
    }
    if (!customerFormData.mg_selected && !customerFormData.pl_selected) {
      errors.variants = 'Please select at least one product variant.'
    }
    if (customerFormData.mg_selected && mgUnits < 1) {
      errors.mg_units = 'Enter Multigrain units (at least 1).'
    }
    if (customerFormData.pl_selected && plUnits < 1) {
      errors.pl_units = 'Enter Plain units (at least 1).'
    }
    return errors
  }

  const isCustomerFormValid =
    !!prices &&
    customerFormData.buyer_name.trim().length >= 2 &&
    PHONE_RE.test(customerFormData.buyer_contact.trim()) &&
    (customerFormData.mg_selected || customerFormData.pl_selected) &&
    (!customerFormData.mg_selected || mgUnits >= 1) &&
    (!customerFormData.pl_selected || plUnits >= 1)

  useEffect(() => {
    fetchTrainerAndSales()
  }, [profile])

  // Load current unit prices once at mount. Demo mode skips (uses fallbacks).
  useEffect(() => {
    if (isDemo) {
      setPrices({ multigrain: 149, plain: 109 })
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const settings = await getPriceSettings()
        if (!cancelled) setPrices(priceMapOf(settings))
      } catch (err) {
        console.warn('Failed to load price_settings — sell forms will stay disabled.', err)
      }
    })()
    return () => { cancelled = true }
  }, [isDemo])

  const fetchTrainerAndSales = async () => {
    if (isDemo) {
      setTrainerId('demo-partner-id')
      setSales(demoPartnerSales())
      setAssignments([])
      setRequests([])
      // Demo mode cannot read the settings table; the fixtures carry the same
      // values it holds (multigrain 2.5, plain 5).
      setShelf(SHELF_LIFE_FALLBACK)
      setBatchMap({})
      initialLoadDoneRef.current = true
      setLoading(false)
      return
    }
    try {
      // Only the very first load shows the full-page spinner; background polls
      // refresh silently (the RefreshButton/status indicator covers those).
      if (!initialLoadDoneRef.current) setLoading(true)
      // Get current user
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || !profile) return

      // sales.trainer_id now points to profiles.id (partner id)
      setTrainerId(user.id)
      await fetchSales(user.id)
      await fetchPartnerOrders(user.id)
      try {
        setShelf(await getShelfLife())
      } catch (e) {
        // No silent fallback to a compiled-in number: rows with a batch still
        // get a real countdown, the rest report unknown.
        console.warn('Shelf-life settings read failed:', e.message)
      }
      // Keep the partner's own name/phone live too (Change 3 behaviour).
      await refreshProfile()
    } catch (error) {
      console.error('Error fetching trainer and sales:', error)
    } finally {
      initialLoadDoneRef.current = true
      setLoading(false)
    }
  }

  // Stock delivered to this partner (partner_assignments) + their open orders
  // (partner_requests). Agent deliveries write partner_assignments, not sales,
  // so available stock must include them.
  const fetchPartnerOrders = async (tid) => {
    try {
      const [asg, reqs] = await Promise.all([
        listMyAssignments(tid),
        listMyRequests(tid),
      ])
      setAssignments(asg)
      setRequests(reqs)
      // partner_assignments.batch_id is stamped by the assign RPC with a FIFO
      // non-expired batch, so these reliably resolve to a server expiry.
      try {
        const map = await getBatchFreshnessMap((asg || []).map((a) => a.batch_id))
        setBatchMap((prev) => ({ ...prev, ...map }))
      } catch (e) {
        console.warn('Batch freshness lookup failed for assignments:', e.message)
      }
    } catch (error) {
      console.error('Error fetching partner orders:', error)
    }
  }

  const fetchSales = async (tid) => {
    try {
      const { data: salesData, error } = await supabase
        .from('sales')
        .select('*')
        .eq('trainer_id', tid)
        .order('purchase_date', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })

      if (error) throw error

      setSales(salesData || [])
      // The real expiry for each sale's source batch. Merged rather than
      // replaced so the assignment fetch's batches survive.
      try {
        const map = await getBatchFreshnessMap((salesData || []).map((r) => r.batch_id))
        setBatchMap((prev) => ({ ...prev, ...map }))
      } catch (e) {
        console.warn('Batch freshness lookup failed for sales:', e.message)
      }
    } catch (error) {
      console.error('Error fetching sales:', error)
    } finally {
      setLoading(false)
    }
  }

  // keepOpen=true ("Save and Next"): after a successful save, clear the form
  // but leave the modal open so the partner can log another customer in a row.
  const handleSaveCustomer = async (keepOpen = false) => {
    if (isDemo) return demoBlock()

    const errors = validateCustomerForm()
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors)
      return
    }
    if (!prices) {
      alert('Prices are still loading. Please try again in a moment.')
      return
    }
    setFormErrors({})

    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || !profile) {
        alert('User session expired. Please refresh the page.')
        return
      }

      const currentTrainerId = trainerId || user.id
      setTrainerId(currentTrainerId)

      // Selected variants → one line item each (units + LIVE unit price from
      // price_settings). The partner can pick Multigrain, Plain, or BOTH on a
      // single entry. Same cached price is displayed AND passed to the RPC.
      const lines = []
      if (customerFormData.mg_selected && mgUnits > 0) {
        lines.push({ key: 'multigrain', variant: VARIANTS.multigrain, units: mgUnits, price: mgPrice })
      }
      if (customerFormData.pl_selected && plUnits > 0) {
        lines.push({ key: 'plain', variant: VARIANTS.plain, units: plUnits, price: plPrice })
      }
      if (lines.length === 0) return
      const totalRevenue = lines.reduce((s, l) => s + l.units * l.price, 0)

      // Upload picture if provided (shared across the variant rows)
      let pictureUrl = null
      if (customerFormData.picture_file) {
        const fileExt = customerFormData.picture_file.name.split('.').pop()
        const fileName = `${Date.now()}_${Math.random().toString(36).substring(7)}.${fileExt}`
        const filePath = `customer-pictures/${fileName}`

        const { error: uploadError } = await supabase.storage
          .from('customer-pictures')
          .upload(filePath, customerFormData.picture_file)

        if (uploadError) {
          console.error('Error uploading picture:', uploadError)
          alert('Failed to upload picture. Please try again.')
          return
        }

        const { data: urlData } = supabase.storage
          .from('customer-pictures')
          .getPublicUrl(filePath)

        pictureUrl = urlData?.publicUrl
      }

      // Fields shared by every row (buyer + optional metadata). Name + phone
      // are guaranteed non-empty here (validator gate above).
      const buyerLocation = customerFormData.buyer_location.trim()
      const basePayload = {
        buyer_name: customerFormData.buyer_name.trim(),
        buyer_contact: customerFormData.buyer_contact.trim(),
      }
      if (customerFormData.purchase_date) {
        basePayload.purchase_date = customerFormData.purchase_date
      }
      if (customerFormData.notes) {
        basePayload.customer_notes = customerFormData.notes
      }
      if (pictureUrl) {
        basePayload.picture_url = pictureUrl
      }

      if (editingSaleId) {
        // Editing is a single-row update — edit mode is single-variant (the
        // chips enforce one selection), so update that one sale row in place.
        const line = lines[0]
        const oldSale = sales.find(s => s.id === editingSaleId)

        const updatePayload = {
          ...basePayload,
          units_sold: line.units,
          product_variant: line.variant.name,
          unit_price: line.price,
        }
        if (buyerLocation) updatePayload.buyer_location = buyerLocation

        const { error } = await supabase
          .from('sales')
          .update(updatePayload)
          .eq('id', editingSaleId)

        if (error) {
          console.error('Update error:', error)
          throw error
        }

        // Audit log: sale updated
        await logAuditEvent({
          actionType: 'UPDATE',
          entityType: 'sale',
          entityId: editingSaleId,
          description: `Updated customer sale: ${customerFormData.buyer_name || 'Unknown'} | ${line.variant.name} | ${line.units} units | ₹${line.units * line.price}`,
          oldValues: oldSale ? {
            buyer_name: oldSale.buyer_name,
            buyer_contact: oldSale.buyer_contact,
            buyer_location: oldSale.buyer_location,
            units_sold: oldSale.units_sold,
            purchase_date: oldSale.purchase_date,
            customer_notes: oldSale.customer_notes,
          } : null,
          newValues: updatePayload,
        })
      } else {
        // Create new sale via SECURITY DEFINER RPC (Phase 4). Each selected
        // variant is drained FIFO from the partner's real in-hand aggregate
        // (existing sales rows' units_sold bumped, or partner_assignments
        // converted). Server enforces the partner_variant_available cap;
        // client-side summary display is advisory only.
        if (!currentTrainerId) {
          alert('Partner profile not found. Please contact admin.')
          return
        }

        // First line carries buyer info; subsequent lines pass null to avoid
        // duplicating buyer_name across multiple rows.
        let attachedBuyer = false
        // Track the first sale row created — used to stamp buyer_location via
        // a post-RPC UPDATE (record_partner_sale doesn't take p_buyer_location).
        let firstSaleId = null
        for (const l of lines) {
          try {
            const receipt = await recordPartnerSale({
              partnerId: currentTrainerId,
              variant: l.key,
              units: l.units,
              unitPrice: l.price,
              buyerName: attachedBuyer ? null : basePayload.buyer_name,
              buyerContact: attachedBuyer ? null : basePayload.buyer_contact,
              pictureUrl: attachedBuyer ? null : (basePayload.picture_url || null),
              customerNotes: attachedBuyer ? null : (basePayload.customer_notes || null),
            })
            if (!attachedBuyer && receipt?.last_sale_id) firstSaleId = receipt.last_sale_id
            attachedBuyer = true
          } catch (err) {
            const msg = err?.message || ''
            if (msg.includes('partner_insufficient_stock')) {
              throw new Error(`Not enough ${l.variant.short} in hand — the partner's available stock is short of ${l.units} units.`)
            }
            if (err?.code === '42501' || msg.includes('Not authorized')) {
              throw new Error('Permission denied. Only the partner (or admin/sales) can record this sale.')
            }
            throw err
          }
        }

        // buyer_location is optional and NOT accepted by record_partner_sale
        // (RPC signature is fixed). Stamp it post-RPC on the first sale row.
        // RLS: trainer_id = auth.uid() covers the partner path. Silent on
        // failure — the sale itself is already committed.
        if (buyerLocation && firstSaleId) {
          const { error: locErr } = await supabase
            .from('sales')
            .update({ buyer_location: buyerLocation })
            .eq('id', firstSaleId)
          if (locErr) console.warn('Failed to stamp buyer_location:', locErr)
        }

        // Audit log per-call is already recorded by recordPartnerSale; add a
        // grouped summary event for the multi-line case.
        if (lines.length > 1) {
          await logAuditEvent({
            actionType: 'CREATE',
            entityType: 'sale',
            entityId: currentTrainerId,
            description: `Created customer sale (multi-variant): ${customerFormData.buyer_name || 'Unknown'} | ${lines.map((l) => `${l.units}×${l.variant.short}`).join(' + ')} | ₹${totalRevenue}`,
            newValues: {
              partner_id: currentTrainerId,
              buyer_name: basePayload.buyer_name,
              buyer_contact: basePayload.buyer_contact,
              buyer_location: buyerLocation || null,
              lines: lines.map((l) => ({ variant: l.variant.short, units: l.units, price: l.price })),
            },
          })
        }
      }

      // Reset the form ready for the next entry (clears variants, units,
      // revenue, buyer, notes, picture; date back to today's default).
      setCustomerFormData(emptyCustomerForm())
      setEditingSaleId(null)
      setIsDateEditable(false)
      setFormErrors({})
      if (keepOpen && !editingSaleId) {
        // "Save and Next" — confirm, keep the modal open for the next customer.
        setSavedToast('Saved ✓')
        setTimeout(() => setSavedToast(null), 2500)
      } else {
        setIsCustomerModalOpen(false)
      }
      await fetchSales(currentTrainerId)
    } catch (error) {
      // Save failed: leave the form data intact so nothing is lost.
      console.error('Error saving customer:', error)
      alert(`Failed to save customer: ${error.message || 'Please try again.'}`)
    }
  }

  // Quick Sale: one insert per variant that has units > 0. Buyer name + phone
  // are REQUIRED; location optional. Stock guard happens client-side from
  // `summary`; live unit price comes from price_settings (loaded at mount).
  const handleSaveQuickSale = async () => {
    if (isDemo) return demoBlock()
    if (quickMgUnits <= 0 && quickPlUnits <= 0) return
    if (quickMgUnits > summary.variants.multigrain.left) return
    if (quickPlUnits > summary.variants.plain.left) return
    if (!prices) {
      alert('Prices are still loading. Please try again in a moment.')
      return
    }
    if (!quickNameValid || !quickPhoneValid) return

    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user || !profile) {
        alert('User session expired. Please refresh the page.')
        return
      }
      const tid = trainerId || user.id
      setTrainerId(tid)

      const buyerName = quickSaleData.customer_name.trim()
      const buyerContact = quickSaleData.customer_phone.trim()
      const buyerLocation = quickSaleData.buyer_location.trim()

      // Quick Sale → SECURITY DEFINER RPC (Phase 4). Server draws down real
      // in-hand units FIFO and caps by partner_variant_available.
      let attachedBuyer = false
      let firstSaleId = null
      const submitLine = async (variantKey, units, price) => {
        try {
          const receipt = await recordPartnerSale({
            partnerId: tid,
            variant: variantKey,
            units,
            unitPrice: price,
            buyerName: attachedBuyer ? null : buyerName,
            buyerContact: attachedBuyer ? null : buyerContact,
          })
          if (!attachedBuyer && receipt?.last_sale_id) firstSaleId = receipt.last_sale_id
          attachedBuyer = true
        } catch (err) {
          const msg = err?.message || ''
          if (msg.includes('partner_insufficient_stock')) {
            throw new Error(`Not enough ${variantKey === 'multigrain' ? 'Multigrain' : 'Plain'} in hand — your available stock is short of ${units} units.`)
          }
          throw err
        }
      }
      if (quickMgUnits > 0) await submitLine('multigrain', quickMgUnits, mgPrice)
      if (quickPlUnits > 0) await submitLine('plain', quickPlUnits, plPrice)

      // Optional buyer_location on the first sale row (post-RPC UPDATE).
      if (buyerLocation && firstSaleId) {
        const { error: locErr } = await supabase
          .from('sales')
          .update({ buyer_location: buyerLocation })
          .eq('id', firstSaleId)
        if (locErr) console.warn('Failed to stamp buyer_location:', locErr)
      }

      closeQuickSale()
      setQuickToast(`Sale recorded: ₹${quickTotal.toLocaleString()}`)
      setTimeout(() => setQuickToast(null), 2500)
      await fetchSales(tid)
    } catch (error) {
      console.error('Error saving quick sale:', error)
      alert(`Failed to record sale: ${error.message || 'Please try again.'}`)
    }
  }

  const handleEditSale = (sale) => {
    setEditingSaleId(sale.id)
    const variantKey =
      sale.product_variant && VARIANTS[sale.product_variant]
        ? sale.product_variant
        : Object.keys(VARIANTS).find((k) => VARIANTS[k].name === sale.product_variant) || ''
    const units = sale.units_sold?.toString() || ''
    setCustomerFormData({
      ...emptyCustomerForm(),
      buyer_name: sale.buyer_name || '',
      buyer_contact: sale.buyer_contact || '',
      buyer_location: sale.buyer_location || '',
      mg_selected: variantKey === 'multigrain',
      pl_selected: variantKey === 'plain',
      mg_units: variantKey === 'multigrain' ? units : '',
      pl_units: variantKey === 'plain' ? units : '',
      purchase_date: sale.purchase_date || new Date().toISOString().split('T')[0],
      notes: sale.customer_notes || '',
    })
    setFormErrors({})
    setIsDateEditable(false)
    setIsCustomerModalOpen(true)
  }

  const handleDeleteSale = async () => {
    if (isDemo) return demoBlock()
    if (!editingSaleId) return

    if (!confirm('Are you sure you want to delete this customer sale? This action cannot be undone.')) {
      return
    }

    try {
      // Get sale data before deletion for audit
      const deletedSale = sales.find(s => s.id === editingSaleId)

      const { error } = await supabase
        .from('sales')
        .delete()
        .eq('id', editingSaleId)

      if (error) {
        console.error('Delete error:', error)
        throw error
      }

      // Audit log: sale deleted
      await logAuditEvent({
        actionType: 'DELETE',
        entityType: 'sale',
        entityId: editingSaleId,
        description: `Deleted customer sale: ${deletedSale?.buyer_name || 'Unknown'} | ${deletedSale?.units_sold || 0} units`,
        oldValues: deletedSale ? {
          buyer_name: deletedSale.buyer_name,
          buyer_contact: deletedSale.buyer_contact,
          units_sold: deletedSale.units_sold,
          purchase_date: deletedSale.purchase_date,
          customer_notes: deletedSale.customer_notes,
        } : null,
      })

      // Reset form and close modal
      setCustomerFormData(emptyCustomerForm())
      setEditingSaleId(null)
      setIsDateEditable(false)
      setIsCustomerModalOpen(false)

      // Refresh sales list
      if (trainerId) {
        await fetchSales(trainerId)
      }
    } catch (error) {
      console.error('Error deleting sale:', error)
      alert(`Failed to delete customer sale: ${error.message || 'Please try again.'}`)
    }
  }

  const handleShowQR = (sale) => {
    if (sale.qr_code_url) {
      setQrImageUrl(sale.qr_code_url)
      setIsQRModalOpen(true)
    } else {
      alert('QR code not available for this sale')
    }
  }

  const handleFileChange = (e) => {
    const file = e.target.files[0]
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        alert('File size must be less than 5MB')
        return
      }
      setCustomerFormData({ ...customerFormData, picture_file: file })
    }
  }

  const isSaleComplete = (sale) => {
    return sale.picture_url && sale.units_sold > 0
  }

  const summary = useMemo(() => {
    const variants = {
      multigrain: { assigned: 0, sold: 0, revenue: 0 },
      plain: { assigned: 0, sold: 0, revenue: 0 },
    }
    let totalUnits = 0
    let totalRevenue = 0

    for (const sale of sales) {
      const units = sale.units_sold || 0
      totalUnits += units
      totalRevenue += saleRevenue(sale)

      variants.multigrain.assigned += sale.multigrain_assigned || 0
      variants.plain.assigned += sale.plain_assigned || 0

      const v = variantFromSale(sale)
      const bucket = v?.name === VARIANTS.plain.name ? variants.plain : variants.multigrain
      bucket.sold += units
      bucket.revenue += saleRevenue(sale)
    }

    // Stock delivered to this partner through the agent/admin workflow
    // (partner_assignments: agent delivery, proactive assign, or an accepted
    // request) is credited PER VARIANT here too — so the Multi-Grain/Plain
    // Assigned & Left cards (and day-cards below) reflect it, exactly like the
    // big "Available Units" number already does. This never writes to sales, so
    // the admin Overview ASSIGNED KPI is left untouched (by design).
    for (const a of assignments) {
      if (a.status !== 'pending' && a.status !== 'confirmed') continue
      const bucket = a.variant === 'plain' ? variants.plain : variants.multigrain
      bucket.assigned += a.units || 0
    }

    variants.multigrain.left = Math.max(0, variants.multigrain.assigned - variants.multigrain.sold)
    variants.plain.left = Math.max(0, variants.plain.assigned - variants.plain.sold)

    const completedSales = sales.filter((sale) => isSaleComplete(sale)).length

    // Per-variant shelf-life tracking. We assume FIFO selling, so the oldest
    // assignment date with stock still on the shelf is the batch most at risk.
    const assignDateOf = (sale) =>
      sale.date_of_assignment || sale.purchase_date || (sale.created_at ? sale.created_at.slice(0, 10) : null)

    // The at-risk row per variant. This used to track the OLDEST ASSIGNMENT
    // DATE and apply a hardcoded shelf life to it. It now tracks the row that
    // EXPIRES SOONEST according to the server, which is both what the at-risk
    // figure actually means and immune to two batches of different ages
    // sharing an assignment date.
    //
    // Ordering is by the resolved expiry instant. A row whose expiry cannot be
    // resolved at all (no batch and no settings value) does not displace one
    // that can — an unknown is not an emergency, and pretending it is would
    // hide a real one.
    const nowMs = Date.now()
    const soonest = { multigrain: null, plain: null }
    const note = (key, startedAt, batchId) => {
      if (!(key in soonest)) return
      const batch = batchId ? batchMap[batchId] : null
      const info = shelfInfo({
        expiryAt: batch?.expiry_at || null,
        startedAt: batch?.created_at || startedAt,
        shelfLifeDays: shelf[key],
        now: nowMs,
      })
      if (!info.known) return
      const best = soonest[key]
      if (!best || info.expiryMs < best.info.expiryMs) {
        soonest[key] = { date: startedAt, info }
      }
    }

    for (const sale of sales) {
      const d = assignDateOf(sale)
      if (!d) continue
      if ((sale.multigrain_assigned || 0) > 0) note('multigrain', d, sale.batch_id)
      if ((sale.plain_assigned || 0) > 0) note('plain', d, sale.batch_id)
    }
    // Workflow deliveries count toward the at-risk batch too.
    for (const a of assignments) {
      if (a.status !== 'pending' && a.status !== 'confirmed') continue
      if ((a.units || 0) <= 0) continue
      const d = (a.confirmed_at || a.assigned_at || a.created_at || '')?.slice(0, 10) || null
      note(a.variant === 'plain' ? 'plain' : 'multigrain', d, a.batch_id)
    }

    const shelfFor = (key) => {
      const left = variants[key].left
      const hit = soonest[key]
      if (left <= 0 || !hit) return null
      const { info } = hit
      return {
        date: hit.date,
        left,
        total: info.total,
        day: info.day,
        daysLeft: info.daysLeft,
        pctUsed: info.pctUsed,
        status: info.status,
        source: info.source,
        // Units at risk = remaining stock once the soonest batch hits its last
        // day or has already expired.
        expiringUnits: info.status === 'expired' || info.lastDay ? left : 0,
      }
    }

    return {
      totalUnits,
      totalRevenue,
      completedSales,
      variants,
      shelf: { multigrain: shelfFor('multigrain'), plain: shelfFor('plain') },
    }
    // shelf + batchMap arrive asynchronously AFTER the first render. Leaving
    // them out of the deps would freeze this memo on the empty maps, so every
    // row would read "unknown" forever and the at-risk figure would never
    // appear — the failure would look like missing data, not a stale memo.
  }, [sales, assignments, shelf, batchMap])

  // Caps for the Add/Edit Customer wheels: the partner can't sell more than is
  // available for that variant. In edit mode the sale being edited already
  // counts as "sold" (so it's excluded from .left); add its own units back so
  // the wheel can still show — and not clamp down — the value being edited.
  const editingSale = editingSaleId ? sales.find((s) => s.id === editingSaleId) : null
  const editVariantKey = editingSale
    ? editingSale.product_variant && VARIANTS[editingSale.product_variant]
      ? editingSale.product_variant
      : Object.keys(VARIANTS).find((k) => VARIANTS[k].name === editingSale.product_variant) || ''
    : ''
  const editUnits = editingSale ? editingSale.units_sold || 0 : 0
  const mgLeft = summary.variants.multigrain.left + (editVariantKey === 'multigrain' ? editUnits : 0)
  const plLeft = summary.variants.plain.left + (editVariantKey === 'plain' ? editUnits : 0)

  // Available = everything delivered to the partner minus everything sold.
  // summary.variants[*].assigned already folds in both delivery sources — the
  // legacy sales *_assigned rows AND partner_assignments (agent delivery /
  // proactive assign / accepted request) — so we derive the headline number
  // straight from the per-variant cards. This keeps the big number and the
  // cards in lock-step (no double counting).
  const availableUnits = useMemo(
    () =>
      Math.max(
        0,
        summary.variants.multigrain.left + summary.variants.plain.left,
      ),
    [summary],
  )

  // Total units = everything ever assigned/delivered to this partner (both
  // delivery sources are already folded into summary.variants[*].assigned).
  const totalUnits = useMemo(
    () => summary.variants.multigrain.assigned + summary.variants.plain.assigned,
    [summary],
  )

  // Per-variant REVENUE = the partner's own cut, not the gross sale value:
  //   (margin% / 100) × LIVE MRP (price_settings) × units SOLD of that variant.
  // Margins live on the profile (per-variant, with a legacy single-value
  // fallback). MRP comes from price_settings (loaded at mount into `prices`);
  // while prices are loading (`prices == null`) the amount reads ₹0.
  const revenueByVariant = useMemo(() => {
    const mgPct = profile?.margin_percent_multigrain ?? profile?.margin_percent ?? 0
    const plPct = profile?.margin_percent_plain ?? profile?.margin_percent ?? 0
    return {
      multigrain: {
        pct: Number(mgPct) || 0,
        price: mgPrice,
        amount: (Number(mgPct) || 0) / 100 * mgPrice * summary.variants.multigrain.sold,
      },
      plain: {
        pct: Number(plPct) || 0,
        price: plPrice,
        amount: (Number(plPct) || 0) / 100 * plPrice * summary.variants.plain.sold,
      },
    }
  }, [profile, summary, mgPrice, plPrice])

  const inrShort = (n) =>
    `₹${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

  // Units pulled back from this partner — shown as a clean list below payments.
  const retractedSales = useMemo(() => {
    return [...sales]
      .filter(
        (s) =>
          (s.retracted_units || 0) > 0 ||
          (s.multigrain_retracted || 0) > 0 ||
          (s.plain_retracted || 0) > 0,
      )
      .sort(
        (a, b) =>
          new Date(b.retract_date || b.created_at || 0).getTime() -
          new Date(a.retract_date || a.created_at || 0).getTime(),
      )
  }, [sales])

  if (loading) {
    return (
      <div className="dashboard-page flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-400 border-t-transparent"></div>
      </div>
    )
  }

  return (
    <>
      <div className="dashboard-page pb-24 sm:pb-8">
        <div className="relative z-10 mb-3 flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
          <div className="flex items-start justify-between gap-4">
            <div>
              <span className="dashboard-kicker">Partner</span>
              <h1 className="dashboard-title mt-2">Sales</h1>
              <PageDescription className="mt-1" />
            </div>
            <RefreshButton onRefresh={refresh} loading={refreshing} />
          </div>
          <div className="dashboard-panel flex items-center justify-between gap-4 rounded-2xl px-4 py-3 xl:max-w-md">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Done</p>
            <p className="text-sm font-semibold text-slate-300">
              {summary.completedSales > 0
                ? `${summary.completedSales} done`
                : 'None yet'}
            </p>
          </div>
        </div>

        {/* Headline figures — what the partner most needs at a glance:
            everything assigned to them, and what's still left to sell. */}
        <div className="mb-4 grid grid-cols-2 gap-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-sm">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-emerald-700">
              Total Units
            </p>
            <p className="mt-1 font-display text-5xl font-extrabold leading-none text-slate-100 sm:text-6xl">
              {totalUnits.toLocaleString()}
            </p>
            <p className="mt-2 text-sm text-slate-400">assigned to you</p>
          </div>
          <div
            className="rounded-2xl border p-5 shadow-sm"
            style={{ backgroundColor: '#024628', borderColor: '#024628' }}
          >
            <p
              className="text-sm font-semibold uppercase tracking-[0.18em]"
              style={{ color: '#FBF3D4' }}
            >
              Available Units
            </p>
            <p
              className="mt-1 font-display text-5xl font-extrabold leading-none sm:text-6xl"
              style={{ color: '#FBF3D4' }}
            >
              {availableUnits.toLocaleString()}
            </p>
            <p className="mt-2 text-sm" style={{ color: 'rgba(251,243,212,0.75)' }}>
              left to sell
            </p>
          </div>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-2 xl:grid-cols-4">
          {/* Per-variant stock cards */}
          <div className="dashboard-panel rounded-xl p-3">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#024628' }} />
              <p className="text-sm font-semibold uppercase tracking-[0.14em] text-emerald-300">Multi-Grain</p>
            </div>
            <div className="mt-2 space-y-1 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Assigned</span>
                <span className="font-semibold text-slate-100">{summary.variants.multigrain.assigned.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Sold</span>
                <span className="font-semibold text-emerald-300">{summary.variants.multigrain.sold.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Left</span>
                <span className="font-semibold text-slate-100">{summary.variants.multigrain.left.toLocaleString()}</span>
              </div>
            </div>
          </div>

          <div className="dashboard-panel rounded-xl p-3">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#FBF3D4' }} />
              <p className="text-sm font-semibold uppercase tracking-[0.14em] text-amber-200">Plain</p>
            </div>
            <div className="mt-2 space-y-1 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Assigned</span>
                <span className="font-semibold text-slate-100">{summary.variants.plain.assigned.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Sold</span>
                <span className="font-semibold text-emerald-300">{summary.variants.plain.sold.toLocaleString()}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Left</span>
                <span className="font-semibold text-slate-100">{summary.variants.plain.left.toLocaleString()}</span>
              </div>
            </div>
          </div>

          {/* Per-variant REVENUE = the partner's own cut (margin% × MRP × units
              sold), not the gross sale value. */}
          <div className="dashboard-panel rounded-xl p-3">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#024628' }} />
              <p className="text-sm font-semibold uppercase tracking-[0.14em] text-emerald-300">MG Revenue</p>
            </div>
            <p className="mt-2 font-display text-2xl font-extrabold leading-none text-slate-100">
              {inrShort(revenueByVariant.multigrain.amount)}
            </p>
            <p className="mt-1.5 text-sm text-slate-400">
              {revenueByVariant.multigrain.pct}% × ₹{revenueByVariant.multigrain.price} ·{' '}
              {summary.variants.multigrain.sold.toLocaleString()} sold
            </p>
          </div>

          <div className="dashboard-panel rounded-xl p-3">
            <div className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#FBF3D4' }} />
              <p className="text-sm font-semibold uppercase tracking-[0.14em] text-amber-200">Plain Revenue</p>
            </div>
            <p className="mt-2 font-display text-2xl font-extrabold leading-none text-slate-100">
              {inrShort(revenueByVariant.plain.amount)}
            </p>
            <p className="mt-1.5 text-sm text-slate-400">
              {revenueByVariant.plain.pct}% × ₹{revenueByVariant.plain.price} ·{' '}
              {summary.variants.plain.sold.toLocaleString()} sold
            </p>
          </div>
        </div>

        {/* Shelf-life day tracking — oldest open stock per variant */}
        {(summary.shelf.multigrain || summary.shelf.plain) && (
          <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              { key: 'multigrain', label: 'Multi-Grain', dot: '#024628', info: summary.shelf.multigrain },
              { key: 'plain',      label: 'Plain',       dot: '#FBF3D4', info: summary.shelf.plain },
            ].filter((v) => v.info).map((v) => {
              const { info } = v
              const barColor =
                info.status === 'active' ? 'bg-emerald-400'
                : info.status === 'expiring_soon' ? 'bg-amber-400'
                : 'bg-rose-400'
              const dayColor =
                info.status === 'active' ? 'text-emerald-600'
                : info.status === 'expiring_soon' ? 'text-amber-600'
                : 'text-rose-600'
              return (
                <div key={v.key} className="dashboard-panel rounded-xl p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: v.dot }} />
                      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-400">{v.label} stock</p>
                    </div>
                    <span className="text-sm font-semibold text-slate-400">
                      {info.status === 'expired' ? 'Shelf life over' : `${info.daysLeft} day${info.daysLeft !== 1 ? 's' : ''} left`}
                    </span>
                  </div>

                  <div className="mt-2 flex items-end justify-between gap-2">
                    <div>
                      <span className={`text-2xl font-extrabold leading-none ${dayColor}`}>Day {info.day}</span>
                      {/* The DAY COUNT, not the fractional shelf life: `day`
                          is clamped to ceil(total), so a 2.5-day life has a
                          short day 3 and printing 2.5 here read "Day 3 of
                          2.5". The exact life is on the shelf-used bar. */}
                      <span className="ml-1 text-sm font-semibold text-slate-400">of {Number.isFinite(info.total) ? Math.max(1, Math.ceil(info.total)) : '—'}</span>
                    </div>
                    <span className="text-sm font-semibold text-slate-100">{info.left} left</span>
                  </div>

                  <div className="mt-2">
                    <div className="mb-1 flex items-center justify-between text-sm uppercase tracking-[0.14em] text-slate-400">
                      <span>Shelf used</span>
                      <span>{Math.round(info.pctUsed)}%</span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F0EBE3]">
                      <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${info.pctUsed}%` }} />
                    </div>
                  </div>

                  {info.expiringUnits > 0 && (
                    <div className="mt-2 rounded-[10px] border border-[#DC2626]/40 bg-[#DC2626]/10 px-2.5 py-1.5 text-sm font-semibold text-[#b91c1c]">
                      ⚠️ {info.expiringUnits} {v.label} unit{info.expiringUnits !== 1 ? 's' : ''} expiring today — sell or return
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Sales History Table */}
        <div className="dashboard-panel overflow-hidden rounded-[32px]">
          <div className="border-b border-[#E8E0D4] px-4 py-5 sm:px-6">
            <p className="text-sm font-semibold uppercase tracking-[0.24em] text-slate-400">List</p>
            <h2 className="mt-2 font-display text-2xl font-semibold tracking-[-0.04em] text-slate-100">Sales</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="dashboard-table w-full">
              <thead>
                <tr className="border-b border-[#E8E0D4]">
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Customer
                  </th>
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Contact
                  </th>
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Product
                  </th>
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Units
                  </th>
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Revenue
                  </th>
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Date
                  </th>
                  <th className="px-3 py-2 text-left text-sm font-semibold uppercase tracking-[0.22em] text-slate-400">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8E0D4]">
                {sales.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="px-4 sm:px-6 py-8 text-left sm:text-center text-slate-400">
                      No sales records found. Tap the + button to add a customer or record a quick sale.
                    </td>
                  </tr>
                ) : (
                  sales.map((sale) => {
                    const complete = isSaleComplete(sale)
                    const revenue = saleRevenue(sale)
                    const variant = variantFromSale(sale)
                    return (
                      <tr
                        key={sale.id}
                        className={`${complete ? 'bg-emerald-400/4' : 'bg-rose-400/4'}`}
                      >
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="text-sm sm:text-base font-medium text-slate-100">
                            {sale.buyer_name || 'N/A'}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="text-sm sm:text-sm text-slate-300 break-all">
                            {sale.buyer_contact || 'N/A'}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="text-sm sm:text-sm text-slate-200">
                            {variant?.name || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="text-sm sm:text-base text-slate-100 font-medium">
                            {sale.units_sold || 0}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="text-sm sm:text-base font-mono text-emerald-300 font-semibold">
                            ₹{revenue.toLocaleString()}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="text-sm sm:text-sm text-slate-300">
                            {sale.purchase_date
                              ? formatDateDDMMYY(sale.purchase_date)
                              : sale.created_at
                                ? formatDateDDMMYY(sale.created_at)
                                : 'N/A'}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex flex-col sm:flex-row gap-2">
                            {sale.qr_code_url && (
                              <button
                                onClick={() => handleShowQR(sale)}
                                className="inline-flex items-center justify-center rounded-full border border-indigo-300/18 bg-indigo-400/12 px-3 py-1.5 text-sm font-semibold text-indigo-500 transition hover:bg-indigo-400/18 sm:text-sm"
                              >
                                QR
                              </button>
                            )}
                            <button
                              onClick={() => handleEditSale(sale)}
                              className="inline-flex items-center justify-center rounded-full border border-[#E8E0D4] bg-[#ECE5DA] px-3 py-1.5 text-sm font-semibold text-slate-100 transition hover:bg-[#ECE5DA] sm:text-sm"
                            >
                              Edit
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Received-stock countdowns + expiry → unsold (Stage 7, read-only). */}
        {!isDemo && (trainerId || profile?.id) && (
          <PartnerUnsold partnerId={trainerId || profile.id} canManage={false} />
        )}

        {/* Credit / payments — owed amounts, upload proof + request mark-paid. */}
        {!isDemo && (trainerId || profile?.id) && (
          <div className="mt-4">
            <PartnerPayments partnerId={trainerId || profile.id} mode="partner" />
          </div>
        )}

        {/* Retracted — units pulled back from this partner. */}
        {!isDemo && retractedSales.length > 0 && (
          <div className="mt-4 dashboard-panel">
            <h3 className="dashboard-title mb-3 text-base">Retracted units</h3>
            <div className="max-h-80 space-y-2 overflow-y-auto">
              {retractedSales.map((sale) => {
                const variant = variantFromSale(sale)
                const mgR = sale.multigrain_retracted || 0
                const plR = sale.plain_retracted || 0
                const label =
                  variant?.short ||
                  (mgR > 0 && plR === 0
                    ? VARIANTS.multigrain.short
                    : plR > 0 && mgR === 0
                      ? VARIANTS.plain.short
                      : 'Mixed')
                const units = sale.retracted_units || mgR + plR
                return (
                  <div
                    key={sale.id}
                    className="flex items-start justify-between gap-3 rounded-xl border border-slate-800 bg-slate-800/40 px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-100">
                        {units} × {label}
                      </p>
                      <p className="mt-0.5 text-sm text-slate-400">
                        {sale.retract_date
                          ? formatDateDDMMYY(sale.retract_date)
                          : sale.date_of_assignment
                            ? formatDateDDMMYY(sale.date_of_assignment)
                            : '—'}
                        {sale.retract_reason && (
                          <span className="capitalize"> · {sale.retract_reason}</span>
                        )}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-rose-700 bg-rose-500/10 px-2.5 py-0.5 text-sm font-medium text-rose-200">
                      Retracted
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <RefreshStatus pullDistance={pullDistance} refreshing={refreshing} at={lastUpdated} onRefresh={refresh} />
      </div>

      {/* Expandable FAB: tap to reveal "New Customer" + "Quick Sale" */}
      {isFabExpanded && (
        <button
          type="button"
          aria-label="Close action menu"
          onClick={() => setIsFabExpanded(false)}
          className="fixed inset-0 z-30 cursor-default bg-[rgba(2,70,40,0.3)] backdrop-blur-[2px]"
        />
      )}
      <div className="fixed bottom-[68px] right-4 z-40 flex flex-col items-end gap-3 lg:bottom-6 lg:right-6">
        {isFabExpanded && (
          <>
            <button
              onClick={() => {
                setIsFabExpanded(false)
                setEditingSaleId(null)
                setCustomerFormData(emptyCustomerForm())
                setFormErrors({})
                setIsDateEditable(false)
                setIsCustomerModalOpen(true)
              }}
              className="flex animate-[fab-rise_180ms_ease-out] items-center gap-2 rounded-full border border-[#013a21] bg-[#024628] py-2 pl-3 pr-4 text-sm font-semibold text-[#fbf3d4] shadow-lg ring-1 ring-black/20 transition hover:bg-[#035c36]"
            >
              <UserPlus size={16} className="text-emerald-300" />
              New Customer
            </button>
            <button
              onClick={() => {
                setIsFabExpanded(false)
                setQuickSaleData(QUICK_SALE_DEFAULTS)
                setIsQuickSaleOpen(true)
              }}
              className="flex animate-[fab-rise_220ms_ease-out] items-center gap-2 rounded-full border border-[#013a21] bg-[#024628] py-2 pl-3 pr-4 text-sm font-semibold text-[#fbf3d4] shadow-lg ring-1 ring-black/20 transition hover:bg-[#035c36]"
            >
              <ShoppingCart size={16} className="text-amber-200" />
              Quick Sale
            </button>
          </>
        )}
        <button
          onClick={() => setIsFabExpanded((v) => !v)}
          className="dashboard-fab flex items-center justify-center rounded-full text-[#fbf3d4] transition-all hover:-translate-y-0.5"
          aria-label={isFabExpanded ? 'Close action menu' : 'Open action menu'}
          aria-expanded={isFabExpanded}
        >
          {isFabExpanded ? <X size={22} /> : <Plus size={22} />}
        </button>
      </div>

      {/* Quick Sale success toast */}
      {quickToast && (
        <div className="fixed bottom-[140px] right-4 z-50 rounded-lg bg-emerald-500/95 px-4 py-2.5 text-sm font-semibold text-[#fbf3d4] shadow-lg lg:bottom-24">
          {quickToast}
        </div>
      )}

      {/* Customer Onboarding Modal */}
      <Modal
        isOpen={isCustomerModalOpen}
        onClose={() => {
          setIsCustomerModalOpen(false)
          setEditingSaleId(null)
          setCustomerFormData(emptyCustomerForm())
          setFormErrors({})
          setIsDateEditable(false)
        }}
        title={editingSaleId ? 'Edit Customer Sale' : 'Add New Customer'}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            // New entries use "Save and Next" (keep open); editing closes.
            handleSaveCustomer(!editingSaleId)
          }}
          className="space-y-4"
        >
          <FormField
            label="Customer Name"
            value={customerFormData.buyer_name}
            onChange={(value) => setCustomerFormData({ ...customerFormData, buyer_name: value })}
            placeholder="Enter customer name"
            required
            error={formErrors.buyer_name}
          />

          <FormField
            label="Customer Number"
            type="tel"
            value={customerFormData.buyer_contact}
            onChange={(value) =>
              setCustomerFormData({
                ...customerFormData,
                buyer_contact: value.replace(/\D/g, '').slice(0, 10),
              })
            }
            placeholder="10-digit mobile number"
            required
            error={formErrors.buyer_contact}
          />

          <FormField
            label="Customer Location"
            value={customerFormData.buyer_location}
            onChange={(value) => setCustomerFormData({ ...customerFormData, buyer_location: value })}
            placeholder="Area / landmark (optional)"
          />

          <div className="mb-4">
            <label className="block text-sm font-semibold text-slate-300 mb-2">
              Product Variant <span className="text-rose-200">*</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { key: 'multigrain', sel: 'mg_selected' },
                { key: 'plain', sel: 'pl_selected' },
              ].map(({ key, sel }) => {
                const variant = VARIANTS[key]
                const active = customerFormData[sel]
                const chipPrice = prices?.[key]
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() =>
                      setCustomerFormData((prev) =>
                        editingSaleId
                          ? {
                              ...prev,
                              mg_selected: key === 'multigrain',
                              pl_selected: key === 'plain',
                            }
                          : { ...prev, [sel]: !prev[sel] },
                      )
                    }
                    aria-pressed={active}
                    className={`rounded-xl border px-3 py-3 text-left transition ${
                      active
                        ? 'border-[#024628] bg-[#024628] text-[#fbf3d4] shadow-sm'
                        : 'border-slate-300 bg-white text-slate-100 hover:border-[#024628]'
                    }`}
                  >
                    <div className="text-sm font-semibold">{variant.short}</div>
                    <div className={`text-sm ${active ? 'text-[#fbf3d4]/80' : 'text-slate-400'}`}>
                      {chipPrice != null ? `₹${chipPrice}/unit` : 'Loading price…'}
                    </div>
                  </button>
                )
              })}
            </div>
            {formErrors.variants && (
              <p className="mt-1.5 text-sm text-rose-400">{formErrors.variants}</p>
            )}
          </div>

          {customerFormData.mg_selected && (
            <div className="mb-4">
              <UnitWheel
                label="Multigrain units"
                value={mgUnits}
                max={mgLeft}
                onChange={(n) => setCustomerFormData({ ...customerFormData, mg_units: n })}
                hint={`Avail: ${mgLeft}`}
              />
              {formErrors.mg_units && (
                <p className="mt-1.5 text-sm text-rose-400">{formErrors.mg_units}</p>
              )}
            </div>
          )}

          {customerFormData.pl_selected && (
            <div className="mb-4">
              <UnitWheel
                label="Plain units"
                value={plUnits}
                max={plLeft}
                onChange={(n) => setCustomerFormData({ ...customerFormData, pl_units: n })}
                hint={`Avail: ${plLeft}`}
              />
              {formErrors.pl_units && (
                <p className="mt-1.5 text-sm text-rose-400">{formErrors.pl_units}</p>
              )}
            </div>
          )}

          <div className="mb-4">
            <label className="block text-sm font-semibold text-slate-300 mb-2">
              Revenue
            </label>
            <div className="dashboard-input flex items-center text-lg font-semibold text-slate-400 cursor-not-allowed opacity-70">
              ₹{previewRevenue.toLocaleString()}
            </div>
            <p className="mt-1.5 text-sm text-slate-400">
              {customerFormData.mg_selected || customerFormData.pl_selected
                ? [
                    customerFormData.mg_selected
                      ? `${mgUnits} × ₹${mgPrice}`
                      : null,
                    customerFormData.pl_selected
                      ? `${plUnits} × ₹${plPrice}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' + ') + ' (live price from Central Stock settings)'
                : 'Select a variant and units to calculate revenue'}
            </p>
          </div>

          <div className="mb-4">
            <label className="block text-sm font-semibold text-slate-300 mb-2">
              Purchase Date
            </label>
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={customerFormData.purchase_date}
                onChange={(e) => setCustomerFormData({ ...customerFormData, purchase_date: e.target.value })}
                disabled={!isDateEditable}
                className="dashboard-input flex-1 disabled:cursor-not-allowed disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => setIsDateEditable(!isDateEditable)}
                className="dashboard-button dashboard-button-secondary px-3 py-2 text-sm"
              >
                {isDateEditable ? 'Lock' : 'Edit'}
              </button>
            </div>
          </div>

          <div className="mb-4">
            <label className="block text-sm font-medium text-slate-300 mb-2">
              Upload Picture
            </label>
            <input
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="dashboard-input w-full text-sm file:mr-4 file:rounded-full file:border-0 file:bg-indigo-400/14 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-indigo-200"
            />
            {customerFormData.picture_file && (
              <p className="mt-2 text-sm text-slate-400">
                Selected: {customerFormData.picture_file.name}
              </p>
            )}
          </div>

          <div className="mb-4">
            <label className="block text-sm font-medium text-slate-300 mb-2">
              Show QR
            </label>
            <button
              type="button"
              onClick={() => {
                // For now, just show a placeholder. In production, generate QR code
                alert('QR code generation feature coming soon')
              }}
              className="dashboard-button dashboard-button-secondary w-full"
            >
              Show QR Code
            </button>
          </div>

          <FormField
            label="Notes"
            type="textarea"
            value={customerFormData.notes}
            onChange={(value) => setCustomerFormData({ ...customerFormData, notes: value })}
            placeholder="Add any notes about this customer..."
          />

          {/* Inline confirmation after a "Save and Next" save */}
          {savedToast && !editingSaleId && (
            <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-3 py-2 text-center text-sm font-semibold text-emerald-600">
              {savedToast}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            {editingSaleId && (
              <button
                type="button"
                onClick={handleDeleteSale}
                className="dashboard-button flex-1 border border-rose-300/18 bg-rose-400/12 text-rose-100"
              >
                Delete
              </button>
            )}
            <button
              type="submit"
              disabled={!isCustomerFormValid}
              className={`dashboard-button dashboard-button-primary disabled:cursor-not-allowed disabled:opacity-50 ${editingSaleId ? 'flex-1' : 'w-full'}`}
            >
              {editingSaleId ? 'Done' : 'Save and Next'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Quick Sale Modal */}
      <Modal isOpen={isQuickSaleOpen} onClose={closeQuickSale} title="Quick Sale">
        {(() => {
          const mgLeft = summary.variants.multigrain.left
          const plLeft = summary.variants.plain.left
          const mgOver = quickMgUnits > mgLeft
          const plOver = quickPlUnits > plLeft
          const valid =
            !!prices &&
            (quickMgUnits > 0 || quickPlUnits > 0) &&
            !mgOver &&
            !plOver &&
            quickNameValid &&
            quickPhoneValid

          return (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                handleSaveQuickSale()
              }}
              className="space-y-4"
            >
              <div>
                <p className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">
                  Your Stock
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="dashboard-panel rounded-xl p-3">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#024628' }} />
                      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-emerald-300">
                        Multi-Grain
                      </p>
                    </div>
                    <p className="mt-1 text-sm text-slate-400">
                      {mgPrice ? `₹${mgPrice}` : '—'} · Avail:{' '}
                      <span className="font-semibold text-slate-100">{mgLeft}</span>
                    </p>
                    <div className="mt-3">
                      <UnitWheel
                        value={quickMgUnits}
                        max={mgLeft}
                        onChange={(n) => setQuickSaleData({ ...quickSaleData, mg_units: n })}
                      />
                    </div>
                  </div>
                  <div className="dashboard-panel rounded-xl p-3">
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: '#FBF3D4' }} />
                      <p className="text-sm font-semibold uppercase tracking-[0.14em] text-amber-200">Plain</p>
                    </div>
                    <p className="mt-1 text-sm text-slate-400">
                      {plPrice ? `₹${plPrice}` : '—'} · Avail:{' '}
                      <span className="font-semibold text-slate-100">{plLeft}</span>
                    </p>
                    <div className="mt-3">
                      <UnitWheel
                        value={quickPlUnits}
                        max={plLeft}
                        onChange={(n) => setQuickSaleData({ ...quickSaleData, plain_units: n })}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <FormField
                label="Customer Name"
                value={quickSaleData.customer_name}
                onChange={(value) => setQuickSaleData({ ...quickSaleData, customer_name: value })}
                placeholder="Enter customer name"
                required
                error={
                  quickSaleData.customer_name && !quickNameValid
                    ? 'Customer name is required.'
                    : undefined
                }
              />

              <FormField
                label="Customer Phone"
                type="tel"
                value={quickSaleData.customer_phone}
                onChange={(value) =>
                  setQuickSaleData({ ...quickSaleData, customer_phone: value.replace(/\D/g, '').slice(0, 10) })
                }
                placeholder="10-digit mobile number"
                required
                error={
                  quickSaleData.customer_phone && !quickPhoneValid
                    ? 'Enter a valid 10-digit number.'
                    : undefined
                }
              />

              <FormField
                label="Customer Location"
                value={quickSaleData.buyer_location}
                onChange={(value) => setQuickSaleData({ ...quickSaleData, buyer_location: value })}
                placeholder="Area / landmark (optional)"
              />

              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-semibold text-emerald-600">Total</span>
                  <span className="font-mono text-base font-semibold text-emerald-100">
                    ₹{quickTotal.toLocaleString()}
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-400">
                  ({quickMgUnits || 0} × ₹{mgPrice}) + ({quickPlUnits || 0} × ₹{plPrice}) — live price
                  from Central Stock settings
                </p>
              </div>

              <button
                type="submit"
                disabled={!valid}
                className="dashboard-button dashboard-button-primary w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                Submit Sale
              </button>
            </form>
          )
        })()}
      </Modal>

      {/* QR Code Modal */}
      <Modal
        isOpen={isQRModalOpen}
        onClose={() => {
          setIsQRModalOpen(false)
          setQrImageUrl(null)
        }}
        title="QR Code"
      >
        {qrImageUrl && (
          <div className="flex justify-center">
            <img src={qrImageUrl} alt="QR Code" className="max-w-full h-auto rounded-lg" />
          </div>
        )}
      </Modal>
    </>
  )
}
