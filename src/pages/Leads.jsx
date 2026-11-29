import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import KPICard from '../components/KPICard'
import DataTable from '../components/DataTable'
import AlertBanner from '../components/AlertBanner'
import Modal from '../components/Modal'
import FormField from '../components/FormField'
import UnitWheel from '../components/UnitWheel'
import RefreshButton from '../components/RefreshButton'
import RefreshStatus from '../components/RefreshStatus'
import useRefreshable from '../lib/useRefreshable'
import { logAuditEvent, createAuditDescription } from '../lib/audit'
import { getBatchFreshnessMap, batchMsLeft, fmtBatchLeft, listBatches } from '../lib/batches'
import { getBatchHolders } from '../lib/batchHolders'
import BatchHoldersCell from '../components/BatchHoldersCell'
import { getAgentBalance, getAgentHoldingsByBatch, retractAgentToCentral, retractSaleToCentral } from '../lib/agentInventory'
import { getPartnerVariantAvailable, retractFromPartner, recordAgentSaleForPartner } from '../lib/partnerInventory'
import { getPriceSettings, priceMapOf } from '../lib/priceSettings'
import { createAssignment, variantLabel } from '../lib/partnerWorkflow'
import { verifyPayment, getProofSignedUrl } from '../lib/payments'
import { formatDateDDMMYY, formatDateTimeDDMMYY } from '../lib/date'
import { useAuth } from '../context/AuthContext'
import { demoBlock, demoLeads, demoLeadSales, demoLeadTrainers, VARIANTS } from '../lib/demoData'
import { PageDescription } from '../components/PageHeader'

function currentTimeHHMM() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function extractTimeHHMM(value) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return currentTimeHHMM()
  const d = value ? new Date(value) : null
  if (!d || Number.isNaN(d.getTime())) return currentTimeHHMM()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function extractDateYMD(value) {
  if (!value) return new Date().toISOString().split('T')[0]
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.split('T')[0]
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? new Date().toISOString().split('T')[0] : d.toISOString().split('T')[0]
}

// Combine a YYYY-MM-DD date and an HH:MM time into a full ISO timestamp so
// shelf-life can be counted from the exact assignment moment.
function combineDateTime(dateStr, timeStr) {
  const date = dateStr || new Date().toISOString().split('T')[0]
  const time = /^\d{2}:\d{2}$/.test(timeStr || '') ? timeStr : '00:00'
  const dt = new Date(`${date}T${time}`)
  return Number.isNaN(dt.getTime()) ? new Date().toISOString() : dt.toISOString()
}

// Unit entry — iOS-style scroll-wheel picker (UnitWheel). Thin wrapper that
// keeps the original prop signature so every call site is unchanged.
function NumberStepper({ label, hint, value, onChange, min = 0, max = 100 }) {
  return (
    <UnitWheel
      label={label}
      hint={hint}
      value={parseInt(value) || 0}
      onChange={onChange}
      min={min}
      max={max}
    />
  )
}

// Infinite-scroll helper: render `step` rows, then load `step` more whenever
// the sentinel scrolls into view (no fixed cap). Resets when the source list
// length changes (e.g. data refresh or history-mode switch).
function useInfiniteList(items, step = 3) {
  const [visible, setVisible] = useState(step)
  const sentinelRef = useRef(null)
  const total = items.length
  useEffect(() => {
    setVisible(step)
  }, [total, step])
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return undefined
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) setVisible((v) => Math.min(v + step, total))
      },
      { rootMargin: '120px' },
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [total, step, visible])
  const capped = Math.min(visible, total)
  return { visible: capped, sentinelRef, hasMore: capped < total }
}

// 10-digit phone required for buyer capture on the Add-Sale form.
const PHONE_RE = /^\d{10}$/

const STATUS_OPTIONS = [
  { value: 'all', label: 'All Status' },
  { value: 'new', label: 'New' },
  { value: 'converted', label: 'Converted' },
  { value: 'lost', label: 'Lost' },
]

export default function Leads() {
  const { isDemo, user, isAdmin, profile } = useAuth()
  const [leads, setLeads] = useState([])
  const [agentBalance, setAgentBalance] = useState(null)
  const [proofMap, setProofMap] = useState({})
  const [verifyingId, setVerifyingId] = useState(null)
  const [sales, setSales] = useState([])
  const [trainers, setTrainers] = useState([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [trainerFilter, setTrainerFilter] = useState('all')
  const [salesSearchQuery, setSalesSearchQuery] = useState('')
  const [salesTrainerFilter, setSalesTrainerFilter] = useState('all')
  const [salesStateFilter, setSalesStateFilter] = useState('all')
  const [salesSortField, setSalesSortField] = useState('units_sold')
  const [salesSortDirection, setSalesSortDirection] = useState('desc')
  const [customersPage, setCustomersPage] = useState(1)
  const [customersItemsPerPage, setCustomersItemsPerPage] = useState(10)
  const [salesPage, setSalesPage] = useState(1)
  const [salesItemsPerPage, setSalesItemsPerPage] = useState(10)
  const [isAddModalOpen, setIsAddModalOpen] = useState(false)
  const [isAddSaleModalOpen, setIsAddSaleModalOpen] = useState(false)
  const [isAddTrainerModalOpen, setIsAddTrainerModalOpen] = useState(false)
  const [isAddSaleEntryModalOpen, setIsAddSaleEntryModalOpen] = useState(false)
  const [isAddRetractModalOpen, setIsAddRetractModalOpen] = useState(false)
  const [editingLeadId, setEditingLeadId] = useState(null)
  const [editingSaleId, setEditingSaleId] = useState(null)
  const [editingSaleData, setEditingSaleData] = useState(null) // Store original sale data for audit
  const [editingLeadData, setEditingLeadData] = useState(null) // Store original lead data for audit
  const [editingTrainerId, setEditingTrainerId] = useState(null)
  const [editingTrainerData, setEditingTrainerData] = useState(null) // Store original trainer data for audit
  // Sealed Add-Sale (Phase-4): agent records a sale on behalf of a partner.
  // record_agent_sale_for_partner FIFO-walks the partner's PA + sales sources
  // and bumps units_sold / converts PA → sales row. Bounded by partner in-hand.
  const [saleEntryFormData, setSaleEntryFormData] = useState({
    trainer_id: '',
    variant: 'multigrain',
    units: '',
    buyer_name: '',
    buyer_contact: '',
    buyer_location: '',
    notes: '',
  })
  const [saleEntryPartnerAvailable, setSaleEntryPartnerAvailable] = useState(null)
  // Live unit prices from logistics.price_settings. Loaded once at mount so
  // that the DISPLAYED price === the CHARGED price for the length of this
  // session. Sell forms stay disabled until this resolves.
  const [prices, setPrices] = useState(null)
  const [retractFormData, setRetractFormData] = useState({
    target: 'partner',       // 'partner' | 'agent' (agent target is admin-only)
    destination: 'agent',    // partner branch: 'agent' (default) | 'central' (admin-only)
    trainer_id: '',
    sale_id: '',
    agent_id: '',            // agent branch
    batch_id: '',            // agent branch (chosen in-hand lot)
    units: '',
    variant: 'multigrain',
    reason: 'damaged',
    notes: '',
  })
  // Phase 3 (SEAL LEAK #1 companion): partner's variant-scoped in-hand aggregate
  // used to cap the retract input when destination = 'agent' (the new atomic
  // RPC path). null = unknown (loading or not applicable).
  const [partnerAvailable, setPartnerAvailable] = useState(null)
  const [retractSaving, setRetractSaving] = useState(false)
  const [leadFormData, setLeadFormData] = useState({
    trainer_id: '',
    trainer_contact: '',
    buyer_name: '',
    buyer_contact: '',
    status: 'new',
  })
  const [saleFormData, setSaleFormData] = useState({
    trainer_id: '',
    multigrain_assigned: '',
    plain_assigned: '',
    units_sold: '',
    date_of_assignment: new Date().toISOString().split('T')[0],
    time_of_assignment: currentTimeHHMM(),
    retracted_units: '',
    payment_method: 'credit',
  })
  const [isDateEditable, setIsDateEditable] = useState(false)
  const [batchMap, setBatchMap] = useState({})
  const [now, setNow] = useState(Date.now())
  // Agent chain: each agent's in-hand stock by batch + a name lookup, so the
  // Agent-active table can show in-hand + downstream-held units per batch.
  const [agentHoldingsByAgent, setAgentHoldingsByAgent] = useState({})
  const [agentById, setAgentById] = useState({})
  // Central batches + who currently holds unsold units from each, for the
  // Available-stock table and the batch history view.
  const [availableBatches, setAvailableBatches] = useState([])
  const [batchHolders, setBatchHolders] = useState({})
  // History tab dropdown: 'agent' = closed agent batches, 'partner' = sold /
  // retracted assignments, 'retracted' = pulled-back units, 'batch' = per-batch
  // lifecycle.
  const [historyMode, setHistoryMode] = useState('agent')
  const [trainerFormData, setTrainerFormData] = useState({
    name: '',
    contact: '',
    notes: '',
    joining_date: new Date().toISOString().split('T')[0],
  })

  // Tick `now` every second so the batch countdowns on Active Sales update
  // live, client-side only (no DB calls).
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const trainerById = useMemo(() => {
    const lookup = {}
    for (const trainer of trainers) {
      if (trainer?.id) {
        lookup[trainer.id] = trainer
      }
    }
    return lookup
  }, [trainers])

  const getPartnerName = (record) => {
    const joinedTrainer = record?.trainers
    const fallbackTrainer = record?.trainer_id ? trainerById[record.trainer_id] : null

    const displayName = joinedTrainer?.name || joinedTrainer?.email || fallbackTrainer?.name
    if (displayName) return displayName
    if (joinedTrainer?.contact || fallbackTrainer?.contact) return joinedTrainer?.contact || fallbackTrainer?.contact
    if (record?.trainer_id) return `Partner (${record.trainer_id.slice(0, 8)})`
    return 'N/A'
  }

  const getPartnerContact = (record) => {
    const joinedTrainer = record?.trainers
    const fallbackTrainer = record?.trainer_id ? trainerById[record.trainer_id] : null
    return joinedTrainer?.contact || fallbackTrainer?.contact || joinedTrainer?.email || fallbackTrainer?.email || ''
  }

  const { refresh, refreshing, lastUpdated, pullDistance } = useRefreshable(() => fetchData())

  useEffect(() => {
    fetchData()
  }, [])

  // Sealed Add-Sale (Phase-4): show the partner's variant-scoped in-hand so
  // the units input caps at what record_agent_sale_for_partner will actually
  // accept. Same partner_variant_available RPC the server uses to enforce.
  useEffect(() => {
    let cancelled = false
    async function load() {
      if (isDemo) { setSaleEntryPartnerAvailable(null); return }
      if (!isAddSaleEntryModalOpen) { setSaleEntryPartnerAvailable(null); return }
      if (!saleEntryFormData.trainer_id || !saleEntryFormData.variant) { setSaleEntryPartnerAvailable(null); return }
      try {
        const n = await getPartnerVariantAvailable(saleEntryFormData.trainer_id, saleEntryFormData.variant)
        if (!cancelled) setSaleEntryPartnerAvailable(n)
      } catch (err) {
        console.warn('getPartnerVariantAvailable (add sale) failed:', err.message)
        if (!cancelled) setSaleEntryPartnerAvailable(null)
      }
    }
    load()
    return () => { cancelled = true }
  }, [isAddSaleEntryModalOpen, saleEntryFormData.trainer_id, saleEntryFormData.variant, isDemo])

  // Phase 3: keep partnerAvailable in sync while the retract modal is open on
  // the partner + return-to-agent path (the only path that hits the atomic RPC).
  useEffect(() => {
    let cancelled = false
    async function load() {
      if (isDemo) { setPartnerAvailable(null); return }
      if (!isAddRetractModalOpen) { setPartnerAvailable(null); return }
      if (retractFormData.target !== 'partner') { setPartnerAvailable(null); return }
      if (retractFormData.destination !== 'agent') { setPartnerAvailable(null); return }
      if (!retractFormData.trainer_id || !retractFormData.variant) { setPartnerAvailable(null); return }
      try {
        const n = await getPartnerVariantAvailable(retractFormData.trainer_id, retractFormData.variant)
        if (!cancelled) setPartnerAvailable(n)
      } catch (err) {
        console.warn('getPartnerVariantAvailable failed:', err.message)
        if (!cancelled) setPartnerAvailable(null)
      }
    }
    load()
    return () => { cancelled = true }
  }, [
    isAddRetractModalOpen,
    retractFormData.target,
    retractFormData.destination,
    retractFormData.trainer_id,
    retractFormData.variant,
    isDemo,
  ])

  const fetchData = async () => {
    if (isDemo) {
      setLeads(demoLeads())
      setSales(demoLeadSales())
      setTrainers(demoLeadTrainers())
      setLoading(false)
      return
    }
    try {
      // Fetch leads with trainer info
      const { data: leadsData, error: leadsError } = await supabase
        .from('leads')
        .select(`
          *,
          trainers:profiles (
            id,
            name:full_name,
            contact:phone_number,
            email
          )
        `)
        .order('created_at', { ascending: false })

      if (leadsError) throw leadsError

      // Fetch sales with trainer info
      const { data: salesData, error: salesError } = await supabase
        .from('sales')
        .select(`
          *,
          trainers:profiles (
            id,
            name:full_name,
            contact:phone_number,
            email
          )
        `)
        .order('date_of_assignment', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })

      if (salesError) throw salesError

      // Fetch partners for filter/forms (kept in trainer-shaped object for UI compatibility).
      // Removed (soft-deleted) partners are excluded so you can't assign new
      // stock to them; their past sales still render from the sales rows.
      const { data: partnersData, error: trainersError } = await supabase
        .from('profiles')
        .select('id, email, full_name, phone_number, notes, created_at, status, margin_percent, margin_percent_multigrain, margin_percent_plain')
        .eq('role', 'partner')
        .order('full_name', { ascending: true, nullsFirst: false })

      if (trainersError) throw trainersError

      const normalizedPartners = (partnersData || [])
        .filter((partner) => partner.status !== 'deleted' && partner.status !== 'inactive')
        .map((partner) => ({
        id: partner.id,
        name: partner.full_name || partner.email || 'N/A',
        contact: partner.phone_number || '',
        email: partner.email || '',
        notes: partner.notes || '',
        created_at: partner.created_at,
        margin_percent: partner.margin_percent,
        margin_percent_multigrain: partner.margin_percent_multigrain,
        margin_percent_plain: partner.margin_percent_plain,
      }))

      setLeads(leadsData || [])
      setSales(salesData || [])
      setTrainers(normalizedPartners)

      // Freshness for any batch-stamped assignments so Active Sales can show a
      // live countdown. Legacy rows (NULL batch_id) simply have no entry.
      try {
        const map = await getBatchFreshnessMap((salesData || []).map((r) => r.batch_id))
        setBatchMap(map)
      } catch (e) {
        console.warn('getBatchFreshnessMap failed:', e.message)
      }

      // Central batches + current per-batch holders for the Available-stock
      // table and the batch history view.
      try {
        const [batchList, holders] = await Promise.all([listBatches(), getBatchHolders()])
        setAvailableBatches(batchList)
        setBatchHolders(holders)
      } catch (e) {
        console.warn('batches / holders fetch failed:', e.message)
      }

      // Logged-in agent's in-hand stock balance (admin → agent → partner ledger).
      try {
        if (user?.id) setAgentBalance(await getAgentBalance(user.id))
      } catch (e) {
        console.warn('getAgentBalance failed:', e.message)
      }

      // Agent chain rows: in-hand stock by batch for every agent that handed
      // out stock (admin can read any agent's ledger via RLS), plus their
      // profile names for the Agent-active table.
      try {
        const agentIds = (salesData || []).map((s) => s.agent_id).filter(Boolean)
        if (user?.id) agentIds.push(user.id)
        const uniqueAgentIds = Array.from(new Set(agentIds))

        const agentMap = {}
        if (uniqueAgentIds.length) {
          const { data: agentProfiles } = await supabase
            .from('profiles')
            .select('id, full_name, phone_number, email')
            .in('id', uniqueAgentIds)
          for (const p of agentProfiles || []) {
            agentMap[p.id] = {
              id: p.id,
              name: p.full_name || p.email || 'Agent',
              contact: p.phone_number || '',
            }
          }
        }
        setAgentById(agentMap)

        const holdingsMap = {}
        await Promise.all(
          uniqueAgentIds.map(async (id) => {
            try {
              holdingsMap[id] = await getAgentHoldingsByBatch(id)
            } catch {
              holdingsMap[id] = []
            }
          }),
        )
        setAgentHoldingsByAgent(holdingsMap)
      } catch (e) {
        console.warn('agent holdings fetch failed:', e.message)
      }

      // Payment proofs for credit assignments awaiting verification, so the agent
      // can view the partner's proof and verify (pending/awaiting → paid).
      try {
        const creditSaleIds = (salesData || [])
          .filter((s) => s.payment_status === 'awaiting_verification')
          .map((s) => s.id)
        if (creditSaleIds.length) {
          const { data: confs } = await supabase
            .from('payment_confirmations')
            .select('sale_id, proof_file_path, status, requested_at')
            .in('sale_id', creditSaleIds)
            .order('requested_at', { ascending: false })
          const map = {}
          for (const c of confs || []) {
            if (!map[c.sale_id]) map[c.sale_id] = c // newest first → keep latest
          }
          setProofMap(map)
        } else {
          setProofMap({})
        }
      } catch (e) {
        console.warn('payment_confirmations fetch failed:', e.message)
      }
    } catch (error) {
      console.error('Error fetching data:', error)
    } finally {
      setLoading(false)
    }
  }

  // Filter leads
  const filteredLeads = leads.filter((lead) => {
    // Status filter
    if (statusFilter !== 'all' && lead.status !== statusFilter) return false

    // Trainer filter
    if (trainerFilter !== 'all' && lead.trainer_id !== trainerFilter) return false

    // Search filter
    if (searchQuery) {
      const query = searchQuery.toLowerCase()
      const matchesTrainer = getPartnerName(lead).toLowerCase().includes(query)
      const matchesBuyer = lead.buyer_name?.toLowerCase().includes(query)
      const matchesContact = lead.buyer_contact?.toLowerCase().includes(query)
      if (!matchesTrainer && !matchesBuyer && !matchesContact) return false
    }

    return true
  })

  // Calculate KPIs
  const totalLeads = leads.length
  const newLeads = leads.filter(l => l.status === 'new').length
  const convertedLeads = leads.filter(l => l.status === 'converted').length
  const lostLeads = leads.filter(l => l.status === 'lost').length
  const conversionRate = totalLeads > 0 ? ((convertedLeads / totalLeads) * 100).toFixed(1) : 0

  const handleEditLead = (lead) => {
    setEditingLeadId(lead.id)
    setEditingLeadData(lead) // Store original data for audit
    setLeadFormData({
      trainer_id: lead.trainer_id || '',
      trainer_contact: lead.trainer_contact || lead.trainers?.contact || '',
      buyer_name: lead.buyer_name || '',
      buyer_contact: lead.buyer_contact || '',
      status: lead.status || 'new',
    })
    setIsAddModalOpen(true)
  }

  const handleDeleteLead = async (id) => {
    if (isDemo) return demoBlock()
    if (!confirm('Are you sure you want to delete this lead? This action cannot be undone.')) {
      return
    }

    try {
      // Get lead data before deletion for audit
      const lead = leads.find(l => l.id === id)

      const { error } = await supabase
        .from('leads')
        .delete()
        .eq('id', id)

      if (error) throw error

      // Log audit event for delete
      const oldLeadDelVals = lead ? {
        buyer_name: lead.buyer_name,
        buyer_contact: lead.buyer_contact,
        status: lead.status,
        trainer_id: lead.trainer_id,
      } : null
      await logAuditEvent({
        actionType: 'DELETE',
        entityType: 'lead',
        entityId: id,
        description: createAuditDescription('DELETE', 'lead', {
          buyer_name: lead?.buyer_name,
        }, null, oldLeadDelVals, null),
        oldValues: oldLeadDelVals,
      })

      await fetchData()
    } catch (error) {
      console.error('Error deleting lead:', error)
      alert('Error deleting lead: ' + error.message)
    }
  }

  const handleSaveLead = async () => {
    if (isDemo) return demoBlock()
    // Partner is optional — a customer logged by an agent goes to admin with no
    // partner linkage (trainer_id stays null). Only the buyer name is required.
    if (!leadFormData.buyer_name?.trim()) {
      alert('Please enter customer name')
      return
    }

    try {
      if (editingLeadId) {
        // Update existing lead
        const { error } = await supabase
          .from('leads')
          .update({
            trainer_id: leadFormData.trainer_id || null,
            trainer_contact: leadFormData.trainer_contact.trim() || null,
            buyer_name: leadFormData.buyer_name.trim(),
            buyer_contact: leadFormData.buyer_contact.trim() || null,
            status: leadFormData.status,
          })
          .eq('id', editingLeadId)

        if (error) throw error

        // Log audit event for update
        const oldLeadVals = editingLeadData ? {
          buyer_name: editingLeadData.buyer_name,
          buyer_contact: editingLeadData.buyer_contact,
          status: editingLeadData.status,
          trainer_id: editingLeadData.trainer_id,
        } : null
        const newLeadVals = {
          buyer_name: leadFormData.buyer_name.trim(),
          buyer_contact: leadFormData.buyer_contact.trim() || null,
          status: leadFormData.status,
          trainer_id: leadFormData.trainer_id,
        }
        await logAuditEvent({
          actionType: 'UPDATE',
          entityType: 'lead',
          entityId: editingLeadId,
          description: createAuditDescription('UPDATE', 'lead', {
            buyer_name: leadFormData.buyer_name.trim(),
          }, null, oldLeadVals, newLeadVals),
          oldValues: oldLeadVals,
          newValues: newLeadVals,
        })
      } else {
        // Insert new lead
        const { data, error } = await supabase
          .from('leads')
          .insert([{
            trainer_id: leadFormData.trainer_id || null,
            trainer_contact: leadFormData.trainer_contact.trim() || null,
            buyer_name: leadFormData.buyer_name.trim(),
            buyer_contact: leadFormData.buyer_contact.trim() || null,
            status: leadFormData.status,
          }])
          .select()
          .single()

        if (error) throw error

        // Log audit event for create
        const newLeadCreateVals = {
          buyer_name: leadFormData.buyer_name.trim(),
          buyer_contact: leadFormData.buyer_contact.trim() || null,
          status: leadFormData.status,
          trainer_id: leadFormData.trainer_id,
        }
        await logAuditEvent({
          actionType: 'CREATE',
          entityType: 'lead',
          entityId: data.id,
          description: createAuditDescription('CREATE', 'lead', {
            buyer_name: leadFormData.buyer_name.trim(),
          }, null, null, newLeadCreateVals),
          newValues: newLeadCreateVals,
        })
      }

      // Reset form and refresh data
      setLeadFormData({
        trainer_id: '',
        trainer_contact: '',
        buyer_name: '',
        buyer_contact: '',
        status: 'new',
      })
      setEditingLeadId(null)
      setEditingLeadData(null)
      setIsAddModalOpen(false)
      await fetchData()
    } catch (error) {
      console.error('Error saving lead:', error)
      alert('Error saving lead: ' + error.message)
    }
  }

  const handleCloseModal = () => {
    setIsAddModalOpen(false)
    setEditingLeadId(null)
    setLeadFormData({
      trainer_id: '',
      trainer_contact: '',
      buyer_name: '',
      buyer_contact: '',
      status: 'new',
    })
  }

  const getStatusBadge = (status) => {
    const styles = {
      new: 'bg-indigo-500/20 text-indigo-500 border-indigo-500/30',
      converted: 'bg-emerald-500/20 text-emerald-600 border-emerald-500/30',
      lost: 'bg-rose-500/20 text-rose-700 border-rose-500/30',
    }
    return (
      <span className={`px-2.5 py-1 text-sm font-medium rounded-full border ${styles[status] || styles.new}`}>
        {status?.charAt(0).toUpperCase() + status?.slice(1)}
      </span>
    )
  }

  const formatPhoneNumber = (contact) => {
    if (!contact) return null
    // Remove all non-digit characters except + for international numbers
    return contact.replace(/[^\d+]/g, '')
  }

  const handleCall = (contact) => {
    const phoneNumber = formatPhoneNumber(contact)
    if (!phoneNumber) {
      alert('No contact number available for this lead')
      return
    }
    window.location.href = `tel:${phoneNumber}`
  }

  const handleCallPartner = (contact) => {
    const phoneNumber = formatPhoneNumber(contact)
    if (!phoneNumber) {
      alert('No contact number available for this partner')
      return
    }
    window.location.href = `tel:${phoneNumber}`
  }

  // Sales functionality
  const getRemainingUnsoldUnits = (sale) => {
    const assigned = sale?.units_assigned || 0
    const sold = sale?.units_sold || 0
    const retracted = sale?.retracted_units || 0
    return Math.max(0, assigned - sold - retracted)
  }
  const isActiveSale = (sale) => getRemainingUnsoldUnits(sale) > 0

  // Batch freshness: an assignment carries the originating batch's expiry clock
  // via batch_id. Legacy / mixed-variant assignments (NULL batch_id) have no
  // batch and are treated as never-expiring (always "active", no countdown).
  const getSaleBatch = (sale) => (sale?.batch_id ? batchMap[sale.batch_id] : null)
  const getSaleMsLeft = (sale) => {
    const batch = getSaleBatch(sale)
    return batch ? batchMsLeft(batch.expiry_at, now) : null
  }
  const isExpiredSale = (sale) => {
    const ms = getSaleMsLeft(sale)
    return ms != null && ms <= 0
  }
  const saleFreshnessCls = (ms) => {
    if (ms == null) return 'text-slate-400'
    if (ms <= 0) return 'text-rose-400'
    if (ms <= 24 * 60 * 60 * 1000) return 'text-amber-200'
    return 'text-emerald-300'
  }

  // Filter sales
  const filteredSales = sales.filter((sale) => {
    if (salesTrainerFilter !== 'all' && sale.trainer_id !== salesTrainerFilter) return false
    if (salesStateFilter === 'active' && !isActiveSale(sale)) return false
    if (salesStateFilter === 'inactive' && isActiveSale(sale)) return false
    if (salesSearchQuery) {
      const query = salesSearchQuery.toLowerCase()
      const matchesTrainer = getPartnerName(sale).toLowerCase().includes(query)
      const matchesContact = getPartnerContact(sale).toLowerCase().includes(query)
      if (!matchesTrainer && !matchesContact) return false
    }
    return true
  })
  const handleSalesSort = (field) => {
    if (salesSortField === field) {
      setSalesSortDirection(salesSortDirection === 'asc' ? 'desc' : 'asc')
    } else {
      setSalesSortField(field)
      setSalesSortDirection('desc')
    }
  }

  const getSaleSortTimestamp = (sale) => {
    const value = sale?.date_of_assignment || sale?.created_at
    if (!value) return 0
    const timestamp = new Date(value).getTime()
    return Number.isNaN(timestamp) ? 0 : timestamp
  }

  // BOX 1 — Active Sales: assignments whose batch clock has NOT expired
  // (NULL-batch legacy rows count as active). Newest assignment first.
  const openAssignments = [...sales]
    .filter((sale) => !isExpiredSale(sale))
    .sort((a, b) => getSaleSortTimestamp(b) - getSaleSortTimestamp(a))
  const openAssignmentsCount = openAssignments.length

  // Retracted — any assignment that had units pulled back (own table on the
  // Assignment page, separate from Active Sales). Newest retraction first.
  const retractedSales = [...sales]
    .filter(
      (sale) =>
        (sale.retracted_units || 0) > 0 ||
        (sale.multigrain_retracted || 0) > 0 ||
        (sale.plain_retracted || 0) > 0,
    )
    .sort(
      (a, b) =>
        new Date(b.retract_date || b.created_at || 0).getTime() -
        new Date(a.retract_date || a.created_at || 0).getTime(),
    )

  // A batch-stamped assignment is single-variant (FIFO picks one batch), so
  // derive that variant from the per-variant assigned split. Mixed/legacy rows
  // return null and are skipped from the agent chain attribution.
  const getSaleVariant = (sale) => {
    const mg = sale?.multigrain_assigned || 0
    const pl = sale?.plain_assigned || 0
    if (mg > 0 && pl === 0) return 'multigrain'
    if (pl > 0 && mg === 0) return 'plain'
    if (sale?.product_variant) {
      const v = String(sale.product_variant).toLowerCase()
      if (v.includes('multi')) return 'multigrain'
      if (v.includes('plain')) return 'plain'
    }
    return null
  }

  // PARTNER chain — one row per assignment (= one batch). Active while the
  // partner still holds unsold units; leaves to history on full sale/retract.
  const partnerActiveRows = useMemo(
    () =>
      [...sales]
        .filter((s) => getRemainingUnsoldUnits(s) > 0)
        .sort((a, b) => getSaleSortTimestamp(b) - getSaleSortTimestamp(a)),
    [sales],
  )
  const partnerHistoryRows = useMemo(
    () =>
      [...sales]
        .filter(
          (s) => getRemainingUnsoldUnits(s) === 0 && ((s.units_sold || 0) > 0 || (s.retracted_units || 0) > 0),
        )
        .sort((a, b) => {
          const at = new Date(a.purchase_date || a.retract_date || a.date_of_assignment || a.created_at || 0).getTime()
          const bt = new Date(b.purchase_date || b.retract_date || b.date_of_assignment || b.created_at || 0).getTime()
          return bt - at
        }),
    [sales],
  )

  // AGENT chain — rows keyed by (agent, batch, variant). The agent's total for
  // a batch = in-hand (ledger, already net of deliveries) + Σ downstream
  // partner-held unsold units from that same batch. A row is active while that
  // total > 0 (agent still holds, or a partner still holds its unsold stock);
  // it moves to history once everything downstream has sold/retracted.
  const { agentActiveRows, agentHistoryRows } = useMemo(() => {
    const map = new Map()
    const ensure = (agentId, batchId, variant, batch) => {
      const key = `${agentId}::${batchId || 'nobatch'}::${variant}`
      if (!map.has(key)) {
        map.set(key, {
          key,
          agentId,
          agentName: agentById[agentId]?.name || 'Agent',
          agentContact: agentById[agentId]?.contact || '',
          variant,
          variant_label: variant === 'plain' ? 'Plain' : 'Multi-Grain',
          batch: batch || null,
          inHand: 0,
          partnerHeld: 0,
          sold: 0,
          retracted: 0,
          lastDate: 0,
        })
      }
      const row = map.get(key)
      if (!row.batch && batch) row.batch = batch
      return row
    }

    // 1) In-hand lots per agent (already excludes delivered units).
    for (const [agentId, holdings] of Object.entries(agentHoldingsByAgent)) {
      for (const h of holdings || []) {
        const row = ensure(agentId, h.batch?.id || null, h.variant, h.batch || null)
        row.inHand += h.units || 0
      }
    }

    // 2) Downstream partner-held / sold / retracted, attributed to the agent
    //    who handed the stock out, keyed by the same batch + variant.
    for (const s of sales) {
      if (!s.agent_id) continue
      const variant = getSaleVariant(s)
      if (!variant) continue
      const batch = s.batch_id ? batchMap[s.batch_id] || null : null
      const row = ensure(s.agent_id, s.batch_id || null, variant, batch)
      row.partnerHeld += getRemainingUnsoldUnits(s)
      row.sold += s.units_sold || 0
      row.retracted += s.retracted_units || 0
      const ts = getSaleSortTimestamp(s)
      if (ts > row.lastDate) row.lastDate = ts
    }

    const all = Array.from(map.values())
    const active = all
      .filter((r) => r.inHand + r.partnerHeld > 0)
      .sort((a, b) => {
        const ad = a.batch?.created_at ? new Date(a.batch.created_at).getTime() : a.lastDate
        const bd = b.batch?.created_at ? new Date(b.batch.created_at).getTime() : b.lastDate
        return bd - ad
      })
    const history = all
      .filter((r) => r.inHand + r.partnerHeld === 0 && (r.sold > 0 || r.retracted > 0))
      .sort((a, b) => b.lastDate - a.lastDate)
    return { agentActiveRows: active, agentHistoryRows: history }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentHoldingsByAgent, sales, agentById, batchMap])

  // BATCH history — one row per central batch with its full lifecycle: units
  // sent, still in central, currently held downstream (agent + partner), sold
  // and retracted. FIFO oldest-first (listBatches order).
  const batchHistoryRows = useMemo(() => {
    return [...availableBatches].map((b) => {
      const holders = batchHolders[b.id] || []
      const heldNow = holders.reduce((sum, h) => sum + (h.units || 0), 0)
      let sold = 0
      let retracted = 0
      for (const s of sales) {
        if (s.batch_id !== b.id) continue
        sold += s.units_sold || 0
        retracted += s.retracted_units || 0
      }
      return { ...b, holders, heldNow, sold, retracted }
    })
  }, [availableBatches, batchHolders, sales])

  // Infinite scroll — show 3 most-recent rows, +3 per scroll, no cap.
  const agentActive = useInfiniteList(agentActiveRows)
  const agentActiveVisible = agentActiveRows.slice(0, agentActive.visible)
  const partnerActive = useInfiniteList(partnerActiveRows)
  const partnerActiveVisible = partnerActiveRows.slice(0, partnerActive.visible)
  const historyList =
    historyMode === 'agent'
      ? agentHistoryRows
      : historyMode === 'partner'
        ? partnerHistoryRows
        : historyMode === 'retracted'
          ? retractedSales
          : batchHistoryRows
  const history = useInfiniteList(historyList)
  const agentHistoryVisible = historyMode === 'agent' ? agentHistoryRows.slice(0, history.visible) : []
  const partnerHistoryVisible = historyMode === 'partner' ? partnerHistoryRows.slice(0, history.visible) : []
  const retractedHistoryVisible = historyMode === 'retracted' ? retractedSales.slice(0, history.visible) : []
  const batchHistoryVisible = historyMode === 'batch' ? batchHistoryRows.slice(0, history.visible) : []

  const sortedSales = [...filteredSales].sort((a, b) => {
    // Priority 1: keep unclosed (active) sales at the top.
    const aActive = isActiveSale(a)
    const bActive = isActiveSale(b)
    if (aActive !== bActive) return aActive ? -1 : 1

    // Priority 2: within each group, newest assignment first.
    const recencyDiff = getSaleSortTimestamp(b) - getSaleSortTimestamp(a)
    if (recencyDiff !== 0) return recencyDiff

    // Priority 3: apply manual table sort only as a tie-breaker.
    let aVal = a[salesSortField]
    let bVal = b[salesSortField]
    
    if (salesSortField === 'trainer_name') {
      aVal = getPartnerName(a)
      bVal = getPartnerName(b)
    } else if (salesSortField === 'retracted') {
      aVal = a.retracted_units || 0
      bVal = b.retracted_units || 0
    }
    
    if (typeof aVal === 'string') {
      return salesSortDirection === 'asc' 
        ? aVal.localeCompare(bVal) 
        : bVal.localeCompare(aVal)
    }
    
    return salesSortDirection === 'asc' ? aVal - bVal : bVal - aVal
  })

  // Pagination calculations
  const customersTotalPages = Math.ceil(filteredLeads.length / customersItemsPerPage)
  const customersStartIndex = (customersPage - 1) * customersItemsPerPage
  const customersEndIndex = customersStartIndex + customersItemsPerPage
  const paginatedCustomers = filteredLeads.slice(customersStartIndex, customersEndIndex)

  const salesTotalPages = Math.ceil(sortedSales.length / salesItemsPerPage)
  const salesStartIndex = (salesPage - 1) * salesItemsPerPage
  const salesEndIndex = salesStartIndex + salesItemsPerPage
  const paginatedSales = sortedSales.slice(salesStartIndex, salesEndIndex)
  const customerCountStart = filteredLeads.length ? customersStartIndex + 1 : 0
  const customerCountEnd = filteredLeads.length ? Math.min(customersEndIndex, filteredLeads.length) : 0
  const salesCountStart = sortedSales.length ? salesStartIndex + 1 : 0
  const salesCountEnd = sortedSales.length ? Math.min(salesEndIndex, sortedSales.length) : 0

  // Reset to page 1 when items per page changes
  useEffect(() => {
    setCustomersPage(1)
  }, [customersItemsPerPage])

  useEffect(() => {
    setSalesPage(1)
  }, [salesItemsPerPage])

  // Load current unit prices once at mount. Demo mode uses old fallbacks so
  // its stubbed screens still render meaningfully.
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

  const today = new Date()
  today.setHours(0, 0, 0, 0) // Normalize to start of day
  
  const getDaysSinceAssignment = (assignmentDate) => {
    if (!assignmentDate) return null
    const assignment = new Date(assignmentDate)
    assignment.setHours(0, 0, 0, 0)
    const diffTime = today - assignment
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24))
    return diffDays
  }

  const getSalesRowClassName = (row) => {
    const retractedUnits = row.retracted_units || 0
    if (retractedUnits > 0) {
      return 'bg-purple-500/10 border-l-2 border-purple-500'
    }
    return ''
  }

  const handleSaveSale = async () => {
    if (isDemo) return demoBlock()

    const multigrainAssigned = parseInt(saleFormData.multigrain_assigned) || 0
    const plainAssigned = parseInt(saleFormData.plain_assigned) || 0
    const totalAssigned = multigrainAssigned + plainAssigned

    if (!saleFormData.trainer_id) {
      alert('Please select a partner')
      return
    }

    if (totalAssigned <= 0) {
      alert('Please enter at least one variant quantity')
      return
    }

    // When only a single variant is assigned, tag the row with that variant so
    // downstream views can attribute it cleanly; mixed assignments stay null.
    // Unit price is stamped from LIVE price_settings (loaded at mount) rather
    // than the old hardcoded VARIANTS.*.price — same cached value both here
    // (display) and on the DB row (audit).
    const singleVariantKey =
      multigrainAssigned > 0 && plainAssigned === 0
        ? 'multigrain'
        : plainAssigned > 0 && multigrainAssigned === 0
          ? 'plain'
          : null
    const singleVariant = singleVariantKey ? VARIANTS[singleVariantKey] : null
    const singleVariantPrice = singleVariantKey ? prices?.[singleVariantKey] ?? null : null

    try {

      // Combine the chosen date + time into a full ISO timestamp so shelf-life
      // is counted from the exact assignment moment, not midnight.
      const assignmentDate = combineDateTime(saleFormData.date_of_assignment, saleFormData.time_of_assignment)

      const insertPayload = {
        trainer_id: saleFormData.trainer_id,
        units_assigned: totalAssigned,
        multigrain_assigned: multigrainAssigned,
        plain_assigned: plainAssigned,
        units_sold: 0,
        date_of_assignment: assignmentDate,
        product_variant: singleVariant?.name || null,
        unit_price: singleVariantPrice,
      };


      if (editingSaleId) {
        const retractedUnits = parseInt(saleFormData.retracted_units) || 0
        const unitsAssigned = totalAssigned
        
        // Validate that retracted units don't exceed assigned units
        if (retractedUnits > unitsAssigned) {
          alert(`Retracted units (${retractedUnits}) cannot exceed assigned units (${unitsAssigned})`)
          return
        }
        
        if (retractedUnits < 0) {
          alert('Retracted units cannot be negative')
          return
        }

        const unitsSold = parseInt(saleFormData.units_sold) || 0
        
        // Validate that units sold don't exceed assigned units (after retracted)
        const availableUnits = unitsAssigned - retractedUnits
        if (unitsSold > availableUnits) {
          alert(`Units sold (${unitsSold}) cannot exceed available units (${availableUnits} = ${unitsAssigned} assigned - ${retractedUnits} retracted)`)
          return
        }
        
        if (unitsSold < 0) {
          alert('Units sold cannot be negative')
          return
        }

        const { error } = await supabase
          .from('sales')
          .update({
            trainer_id: saleFormData.trainer_id,
            units_assigned: unitsAssigned,
            multigrain_assigned: multigrainAssigned,
            plain_assigned: plainAssigned,
            units_sold: unitsSold,
            date_of_assignment: assignmentDate,
            retracted_units: retractedUnits,
            product_variant: singleVariant?.name || null,
            unit_price: singleVariantPrice,
          })
          .eq('id', editingSaleId)

        
        if (error) throw error

        // Log audit event for update
        const trainer = trainers.find(t => t.id === saleFormData.trainer_id)
        const oldVals = editingSaleData ? {
          units_assigned: editingSaleData.units_assigned,
          units_sold: editingSaleData.units_sold,
          retracted_units: editingSaleData.retracted_units || 0,
          date_of_assignment: editingSaleData.date_of_assignment,
        } : null
        const newVals = {
          units_assigned: unitsAssigned,
          units_sold: unitsSold,
          retracted_units: retractedUnits,
          date_of_assignment: assignmentDate,
        }
        await logAuditEvent({
          actionType: 'UPDATE',
          entityType: 'sale',
          entityId: editingSaleId,
          description: createAuditDescription('UPDATE', 'sale', {
            units_assigned: unitsAssigned,
            units_sold: unitsSold,
            retracted_units: retractedUnits,
            date_of_assignment: assignmentDate,
          }, trainer, oldVals, newVals),
          oldValues: oldVals,
          newValues: newVals,
          metadata: {
            trainer_id: saleFormData.trainer_id,
            trainer_name: trainer?.name,
          },
        })
      } else {
        // Sealed agent → partner handoff (Phase-2). create_partner_assignment_from_agent
        // verifies the agent's variant-scoped in-hand, FIFO-picks their oldest
        // non-expired batch, and ATOMICALLY writes the partner_assignments 'pending'
        // row + agent_inventory_ledger 'delivered' debit. Raises agent_insufficient_stock
        // when short. Each variant is a separate call because the RPC is single-variant.
        const trainer = trainers.find(t => t.id === saleFormData.trainer_id)
        try {
          if (multigrainAssigned > 0) {
            await createAssignment({
              partnerId: saleFormData.trainer_id,
              salespersonId: profile.id,
              variant: 'multigrain',
              units: multigrainAssigned,
            })
          }
          if (plainAssigned > 0) {
            await createAssignment({
              partnerId: saleFormData.trainer_id,
              salespersonId: profile.id,
              variant: 'plain',
              units: plainAssigned,
            })
          }
        } catch (err) {
          if (err.code === 'agent_insufficient_stock') {
            const m = /has\s+(\d+).*needs\s+(\d+)/i.exec(err.message || '')
            const has = m ? m[1] : '?'
            const needs = m ? m[2] : '?'
            alert(`You have only ${has} × the requested variant in hand — need ${needs}. Assignment aborted.`)
            return
          }
          throw err
        }

        await logAuditEvent({
          actionType: 'CREATE',
          entityType: 'partner_assignment',
          entityId: saleFormData.trainer_id,
          description: createAuditDescription('CREATE', 'partner_assignment', {
            units_assigned: insertPayload.units_assigned,
          }, trainer, null, insertPayload),
          newValues: insertPayload,
          metadata: {
            trainer_id: saleFormData.trainer_id,
            trainer_name: trainer?.name,
            date_of_assignment: assignmentDate,
          },
        })
      }

      setSaleFormData({
        trainer_id: '',
        multigrain_assigned: '',
        plain_assigned: '',
        units_sold: '',
        date_of_assignment: new Date().toISOString().split('T')[0],
        time_of_assignment: currentTimeHHMM(),
        retracted_units: '',
        payment_method: 'credit',
      })
      setIsDateEditable(false)
      setEditingSaleId(null)
      setEditingSaleData(null)
      setIsAddSaleModalOpen(false)
      await fetchData()
    } catch (error) {
      console.error('Error saving sale:', error)
      alert('Error saving sale: ' + error.message)
    }
  }

  // Agent/admin marks a credit assignment paid after seeing the partner's proof.
  // verify_payment is admin/sales gated server-side; sets payment_status = 'paid'.
  const handleVerifyPayment = async (sale) => {
    if (isDemo) return demoBlock()
    setVerifyingId(sale.id)
    try {
      await verifyPayment(sale.id)
      await fetchData()
    } catch (error) {
      console.error('Verify payment failed:', error)
      alert('Could not mark as paid: ' + (error.message || error))
    } finally {
      setVerifyingId(null)
    }
  }

  const viewProof = async (path) => {
    try {
      const url = await getProofSignedUrl(path, 120)
      if (url) window.open(url, '_blank', 'noopener,noreferrer')
    } catch (e) {
      console.error('Proof URL failed:', e)
    }
  }

  const handleEditSale = (sale) => {
    // Derive each variant's assigned count from the stored columns; legacy rows
    // (single units_assigned, no breakdown) fall back to attributing the total
    // to the row's tagged variant, defaulting to multi-grain.
    const mg = sale.multigrain_assigned != null ? sale.multigrain_assigned : null
    const pl = sale.plain_assigned != null ? sale.plain_assigned : null
    let multigrain = mg ?? 0
    let plain = pl ?? 0
    if (mg == null && pl == null) {
      if (sale.product_variant === VARIANTS.plain.name) plain = sale.units_assigned || 0
      else multigrain = sale.units_assigned || 0
    }
    setSaleFormData({
      trainer_id: sale.trainer_id,
      multigrain_assigned: multigrain,
      plain_assigned: plain,
      units_sold: sale.units_sold || 0,
      date_of_assignment: extractDateYMD(sale.date_of_assignment || sale.created_at),
      time_of_assignment: extractTimeHHMM(sale.date_of_assignment || sale.created_at),
      retracted_units: sale.retracted_units || 0,
    })
    setIsDateEditable(false)
    setEditingSaleId(sale.id)
    setEditingSaleData(sale) // Store original data for audit
    setIsAddSaleModalOpen(true)
  }

  const handleDeleteSale = async (id) => {
    if (isDemo) return demoBlock()
    if (!confirm('Are you sure you want to delete this sale?')) return

    try {
      // Get sale data before deletion for audit
      const sale = sales.find(s => s.id === id)
      const trainer = sale ? trainers.find(t => t.id === sale.trainer_id) : null

      const { error } = await supabase
        .from('sales')
        .delete()
        .eq('id', id)

      if (error) throw error

      // Log audit event for delete
      const oldVals = sale ? {
        units_assigned: sale.units_assigned,
        units_sold: sale.units_sold,
        retracted_units: sale.retracted_units || 0,
        date_of_assignment: sale.date_of_assignment,
      } : null
      await logAuditEvent({
        actionType: 'DELETE',
        entityType: 'sale',
        entityId: id,
        description: createAuditDescription('DELETE', 'sale', {}, trainer, oldVals, null),
        oldValues: oldVals,
        metadata: {
          trainer_id: sale?.trainer_id,
          trainer_name: trainer?.name,
        },
      })

      await fetchData()
    } catch (error) {
      console.error('Error deleting sale:', error)
      alert('Error deleting sale: ' + error.message)
    }
  }

  const handleCloseSaleModal = () => {
    setIsAddSaleModalOpen(false)
    setEditingSaleId(null)
    setEditingSaleData(null)
    setIsDateEditable(false)
    setSaleFormData({
      trainer_id: '',
      multigrain_assigned: '',
      plain_assigned: '',
      units_sold: '',
      date_of_assignment: new Date().toISOString().split('T')[0],
      time_of_assignment: currentTimeHHMM(),
      retracted_units: '',
    })
  }

  // Trainer functions
  const handleSaveTrainer = async () => {
    if (isDemo) return demoBlock()
    if (!trainerFormData.name.trim()) {
      alert('Please enter a partner name')
      return
    }

    try {
      const joiningTimestamp = trainerFormData.joining_date 
        ? new Date(trainerFormData.joining_date).toISOString()
        : new Date().toISOString()

      if (editingTrainerId) {
        const { error } = await supabase
          .from('profiles')
          .update({
            full_name: trainerFormData.name.trim(),
            phone_number: trainerFormData.contact.trim() || null,
            notes: trainerFormData.notes.trim() || null,
            created_at: joiningTimestamp,
          })
          .eq('role', 'partner')
          .eq('id', editingTrainerId)

        if (error) throw error

        // Log audit event for update
        const oldTrainerVals = editingTrainerData ? {
          full_name: editingTrainerData.name,
          phone_number: editingTrainerData.contact,
          notes: editingTrainerData.notes,
          created_at: editingTrainerData.created_at,
        } : null
        const newTrainerVals = {
          full_name: trainerFormData.name.trim(),
          phone_number: trainerFormData.contact.trim() || null,
          notes: trainerFormData.notes.trim() || null,
          created_at: joiningTimestamp,
        }
        await logAuditEvent({
          actionType: 'UPDATE',
          entityType: 'user',
          entityId: editingTrainerId,
          description: createAuditDescription('UPDATE', 'user', {
            name: trainerFormData.name.trim(),
          }, null, oldTrainerVals, newTrainerVals),
          oldValues: oldTrainerVals,
          newValues: newTrainerVals,
        })
      } else {
        alert('Create new partners from the Partners page.')
        return
      }

      setTrainerFormData({
        name: '',
        contact: '',
        notes: '',
        joining_date: new Date().toISOString().split('T')[0],
      })
      setEditingTrainerId(null)
      setEditingTrainerData(null)
      setIsAddTrainerModalOpen(false)
      await fetchData()
    } catch (error) {
      console.error('Error saving trainer:', error)
      alert('Error saving partner: ' + error.message)
    }
  }

  const handleCloseTrainerModal = () => {
    setIsAddTrainerModalOpen(false)
    setEditingTrainerId(null)
    setTrainerFormData({
      name: '',
      contact: '',
      notes: '',
      joining_date: new Date().toISOString().split('T')[0],
    })
  }

  // Sealed Add-Sale (Phase-4). record_agent_sale_for_partner FIFO-walks the
  // partner's own sources (sales + partner_assignments) oldest-first and either
  // bumps units_sold on an existing sales row OR converts a partner_assignment
  // into a fresh sales row. Refuses if requested units exceed the partner's
  // variant-scoped in-hand (partner_insufficient_stock). No direct sales UPDATEs.
  const handleSaveSaleEntry = async () => {
    if (isDemo) return demoBlock()
    if (!saleEntryFormData.trainer_id) {
      alert('Please select a partner')
      return
    }
    if (!saleEntryFormData.variant) {
      alert('Please select a variant')
      return
    }
    const units = parseInt(saleEntryFormData.units)
    if (!units || units <= 0) {
      alert('Please enter valid units')
      return
    }
    if (saleEntryPartnerAvailable !== null && units > saleEntryPartnerAvailable) {
      const vLabel = saleEntryFormData.variant === 'plain' ? 'Plain' : 'Multi-Grain'
      alert(`Partner has only ${saleEntryPartnerAvailable} × ${vLabel} in hand — cannot record ${units}.`)
      return
    }
    const buyerName = saleEntryFormData.buyer_name.trim()
    const buyerContact = saleEntryFormData.buyer_contact.trim()
    const buyerLocation = saleEntryFormData.buyer_location.trim()
    if (!buyerName) {
      alert('Buyer name is required.')
      return
    }
    if (!PHONE_RE.test(buyerContact)) {
      alert('Enter a valid 10-digit buyer phone number.')
      return
    }
    if (!prices) {
      alert('Prices are still loading. Please try again in a moment.')
      return
    }
    const unitPrice = prices[saleEntryFormData.variant] ?? null

    try {
      const trainer = trainers.find(t => t.id === saleEntryFormData.trainer_id)
      const receipt = await recordAgentSaleForPartner({
        agentId: profile.id,
        partnerId: saleEntryFormData.trainer_id,
        variant: saleEntryFormData.variant,
        units,
        unitPrice,
        buyerName,
        buyerContact,
        customerNotes: saleEntryFormData.notes || null,
      })

      // Optional buyer_location: recorded post-RPC on the sale row the RPC
      // created/updated. record_agent_sale_for_partner doesn't accept
      // p_buyer_location; RLS is_admin_or_sales() covers this UPDATE.
      if (buyerLocation && receipt?.last_sale_id) {
        const { error: locErr } = await supabase
          .from('sales')
          .update({ buyer_location: buyerLocation })
          .eq('id', receipt.last_sale_id)
        if (locErr) console.warn('Failed to stamp buyer_location:', locErr)
      }

      await logAuditEvent({
        actionType: 'CREATE',
        entityType: 'sale',
        entityId: saleEntryFormData.trainer_id,
        description: `Recorded ${units} × ${variantLabel(saleEntryFormData.variant)} sale for partner ${trainer?.name || ''}`.trim(),
        newValues: {
          trainer_id: saleEntryFormData.trainer_id,
          variant: saleEntryFormData.variant,
          units,
          unit_price: unitPrice,
          buyer_name: buyerName,
          buyer_contact: buyerContact,
          buyer_location: buyerLocation || null,
        },
        metadata: {
          trainer_id: saleEntryFormData.trainer_id,
          trainer_name: trainer?.name,
        },
      })

      setSaleEntryFormData({
        trainer_id: '',
        variant: 'multigrain',
        units: '',
        buyer_name: '',
        buyer_contact: '',
        buyer_location: '',
        notes: '',
      })
      setIsAddSaleEntryModalOpen(false)
      await fetchData()
    } catch (error) {
      console.error('Error saving sale entry:', error)
      let message = error.message || 'Could not record sale.'
      if ((error.message || '').startsWith('partner_insufficient_stock')) {
        const m = /has\s+(\d+),\s*needs\s+(\d+)/i.exec(error.message || '')
        const has = m ? m[1] : '?'
        const needs = m ? m[2] : units
        const vLabel = saleEntryFormData.variant === 'plain' ? 'Plain' : 'Multi-Grain'
        message = `Partner has only ${has} × ${vLabel} in hand — cannot record ${needs}.`
      }
      alert(message)
    }
  }

  const handleCloseSaleEntryModal = () => {
    setIsAddSaleEntryModalOpen(false)
    setSaleEntryFormData({
      trainer_id: '',
      variant: 'multigrain',
      units: '',
      buyer_name: '',
      buyer_contact: '',
      buyer_location: '',
      notes: '',
    })
  }

  const handleSaveRetractEntry = async () => {
    if (isDemo) return demoBlock()

    const units = parseInt(retractFormData.units)
    if (!units || units <= 0) {
      alert('Please enter valid units')
      return
    }
    if (!retractFormData.reason) {
      alert('Please select a reason')
      return
    }

    // Admin retracting from an AGENT → always back to CENTRAL stock (rule 2).
    if (isAdmin && retractFormData.target === 'agent') {
      if (!retractFormData.agent_id) {
        alert('Please select an agent')
        return
      }
      if (!retractFormData.batch_id) {
        alert('Please select an in-hand batch lot')
        return
      }
      try {
        const lots = agentHoldingsByAgent[retractFormData.agent_id] || []
        const lot = lots.find((l) => (l.batch?.id || '') === retractFormData.batch_id)
        if (!lot) {
          alert('Selected lot not found')
          return
        }
        if (units > (lot.units || 0)) {
          alert(`Units (${units}) cannot exceed the agent's in-hand units for this lot (${lot.units || 0})`)
          return
        }
        await retractAgentToCentral({
          agentId: retractFormData.agent_id,
          batchId: retractFormData.batch_id,
          variant: lot.variant,
          units,
          reason: retractFormData.reason,
          notes: retractFormData.notes || null,
        })
        handleCloseRetractModal()
        await fetchData()
      } catch (error) {
        console.error('Error retracting agent units to central:', error)
        alert('Error retracting to central: ' + error.message)
      }
      return
    }

    // Otherwise we are retracting from a PARTNER.
    if (!retractFormData.trainer_id) {
      alert('Please select a partner')
      return
    }

    // Admin chose to send the partner's units back to CENTRAL (rule 3b).
    // This path stays per-sale (retract_sale_to_central bumps a specific sales
    // row's retract counters AND restores the originating central batch).
    if (isAdmin && retractFormData.destination === 'central') {
      if (!retractFormData.sale_id) {
        alert('Please select an active shipment')
        return
      }
      try {
        const sale = sales.find(s => s.id === retractFormData.sale_id)
        if (!sale) {
          alert('Selected shipment not found')
          return
        }
        const remainingUnsold = getRemainingUnsoldUnits(sale)
        if (units > remainingUnsold) {
          alert(`Units (${units}) cannot exceed remaining unsold units (${remainingUnsold})`)
          return
        }
        setRetractSaving(true)
        await retractSaleToCentral({
          saleId: sale.id,
          variant: retractFormData.variant,
          units,
          reason: retractFormData.reason,
          notes: retractFormData.notes || null,
        })
        handleCloseRetractModal()
        await fetchData()
      } catch (error) {
        console.error('Error retracting to central:', error)
        alert('Error retracting to central: ' + error.message)
      } finally {
        setRetractSaving(false)
      }
      return
    }

    // Default (agent retract, or admin "return to agent"): atomic
    // retract_from_partner RPC. Aggregate FIFO across sales rows +
    // partner_assignments, refuses if p_units exceeds partner's variant-scoped
    // in-hand, credits each source agent's ledger as 'returned' with the
    // originating batch_id preserved. Replaces the prior non-atomic path.
    try {
      setRetractSaving(true)
      await retractFromPartner({
        partnerId: retractFormData.trainer_id,
        variant: retractFormData.variant,
        units,
        reason: retractFormData.reason,
        notes: retractFormData.notes || null,
      })
      handleCloseRetractModal()
      await fetchData()
    } catch (error) {
      console.error('Error saving retract entry:', error)
      let message = error.message || 'Could not complete retract.'
      if ((error.message || '').startsWith('partner_insufficient_stock')) {
        const m = /has\s+(\d+),\s*needs\s+(\d+)/i.exec(error.message || '')
        const has = m ? m[1] : '?'
        const needs = m ? m[2] : units
        const vLabel = retractFormData.variant === 'plain' ? 'Plain' : 'Multi-Grain'
        message = `Partner has only ${has} × ${vLabel} in hand — cannot retract ${needs}.`
      }
      alert(message)
    } finally {
      setRetractSaving(false)
    }
  }

  const handleCloseRetractModal = () => {
    setIsAddRetractModalOpen(false)
    setRetractFormData({
      target: 'partner',
      destination: 'agent',
      trainer_id: '',
      sale_id: '',
      agent_id: '',
      batch_id: '',
      units: '',
      variant: 'multigrain',
      reason: 'damaged',
      notes: '',
    })
  }

  const getTrainerActiveSales = (trainerId) => {
    return sales.filter(s => s.trainer_id === trainerId && isActiveSale(s))
  }

  const salesColumns = [
    {
      key: 'trainer_name',
      label: 'Partner',
      sortable: true,
      render: (_, row) => {
        const partnerName = getPartnerName(row)
        const partnerContact = getPartnerContact(row)
        return (
          <div>
            <p className="font-medium text-slate-100">{partnerName}</p>
            <p className="text-sm text-slate-400">{partnerContact || 'No contact'}</p>
          </div>
        )
      },
    },
    {
      key: 'units_assigned',
      label: 'Assigned',
      sortable: true,
      render: (value) => (
        <span className="font-mono">{value || 0}</span>
      ),
    },
    {
      key: 'units_sold',
      label: 'Sold',
      sortable: true,
      render: (value, row) => {
        const percentage = row.units_assigned > 0 
          ? ((value / row.units_assigned) * 100).toFixed(0) 
          : 0
        return (
          <div className="flex items-center gap-2">
            <span className="font-mono font-semibold text-emerald-300">{value || 0}</span>
            <span className="text-sm text-slate-400">({percentage}%)</span>
          </div>
        )
      },
    },
    {
      key: 'product_variant',
      label: 'Product',
      sortable: true,
      render: (value) => (
        <span className="text-slate-200">{value || '—'}</span>
      ),
    },
    {
      key: 'retracted',
      label: 'Retracted',
      sortable: true,
      render: (_, row) => {
        const retractedUnits = row.retracted_units || 0
        const percentage = row.units_assigned > 0 
          ? ((retractedUnits / row.units_assigned) * 100).toFixed(0) 
          : 0
        return retractedUnits > 0 ? (
          <div className="flex items-center gap-2">
            <span className="font-mono font-semibold text-[#7e22ce]">{retractedUnits}</span>
            <span className="text-sm text-[#7e22ce]">({percentage}%)</span>
          </div>
        ) : (
          <span className="font-mono text-slate-400">0</span>
        )
      },
    },
    {
      key: 'date_of_assignment',
      label: 'Date of Asn',
      sortable: true,
      render: (value, row) => {
        if (!value) return <span className="text-slate-400">N/A</span>
        
        const daysSince = getDaysSinceAssignment(value)
        const displayDate = formatDateTimeDDMMYY(value)
        
        if (daysSince === null) {
          return <span>{displayDate}</span>
        }
        
        // Show days until 6 days, after that show N/A
        if (Math.abs(daysSince) > 6) {
          return <span>{displayDate}</span>
        }
        
        // Show days difference (negative for past, positive for future)
        const daysText = daysSince === 0 ? 'Today' : daysSince > 0 ? `+${daysSince}` : `${daysSince}`
        
        return (
          <div className="flex items-center gap-2">
            <span>{displayDate}</span>
            <span className="px-2 py-0.5 text-sm bg-slate-700 text-slate-300 rounded-full">
              {daysText}
            </span>
          </div>
        )
      },
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (_, row) => (
        <div className="flex items-center gap-2">
          <button
            onClick={() => handleEditSale(row)}
            className="px-3 py-1 text-sm bg-indigo-500/20 text-indigo-500 hover:bg-indigo-500/30 rounded transition-colors"
          >
            Edit
          </button>
        </div>
      ),
    },
  ]

  const columns = [
    {
      key: 'trainer_name',
      label: 'Partner',
      render: (_, row) => (
        <div>
          <p className="font-medium text-slate-100">{getPartnerName(row)}</p>
        </div>
      ),
    },
    {
      key: 'buyer_name',
      label: 'Buyer',
      render: (value, row) => (
        <div>
          <p className="font-medium text-slate-100">{value || 'N/A'}</p>
          <p className="text-sm text-slate-400">{row.buyer_contact}</p>
        </div>
      ),
    },
    {
      key: 'created_at',
      label: 'Joined',
      render: (value) => (
        <span className="text-slate-400">
          {value ? formatDateDDMMYY(value) : 'N/A'}
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (_, row) => (
        <div className="flex items-center gap-2">
          {row.buyer_contact && (
            <button
              onClick={() => handleCall(row.buyer_contact)}
              className="px-3 py-1 text-sm bg-emerald-500/20 text-emerald-600 hover:bg-emerald-500/30 rounded transition-colors flex items-center gap-1"
              title={`Call ${row.buyer_contact}`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
              </svg>
              Call
            </button>
          )}
          <button
            onClick={() => handleEditLead(row)}
            className="px-3 py-1 text-sm bg-indigo-500/20 text-indigo-500 hover:bg-indigo-500/30 rounded transition-colors"
          >
            Edit
          </button>
        </div>
      ),
    },
  ]

  const renderSalesCard = (sale) => (
    <div key={sale.id} className={`rounded-xl border border-slate-800 bg-slate-900 p-4 ${getSalesRowClassName(sale)}`}>
      <div className="mb-3">
        <p className="font-semibold text-slate-100">{getPartnerName(sale)}</p>
        <p className="text-sm text-slate-400">{getPartnerContact(sale) || 'No contact'}</p>
      </div>
      <div className="grid grid-cols-2 gap-3 mb-3">
        <div>
          <p className="text-sm text-slate-400">Assigned</p>
          <p className="font-mono text-slate-100">{sale.units_assigned || 0}</p>
        </div>
        <div>
          <p className="text-sm text-slate-400">Sold</p>
          <p className="font-mono text-emerald-300">{sale.units_sold || 0}</p>
        </div>
        <div>
          <p className="text-sm text-slate-400">Retracted</p>
          <p className="font-mono text-[#7e22ce]">{sale.retracted_units || 0}</p>
        </div>
        <div>
          <p className="text-sm text-slate-400">Product</p>
          <p className="text-sm text-slate-200">{sale.product_variant || '—'}</p>
        </div>
        <div>
          <p className="text-sm text-slate-400">Date of Asn</p>
          <p className="text-sm text-slate-300">
            {sale.date_of_assignment ? formatDateTimeDDMMYY(sale.date_of_assignment) : 'N/A'}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {getPartnerContact(sale) && (
          <button
            onClick={() => handleCallPartner(getPartnerContact(sale))}
            className="flex-1 px-3 py-2 text-sm bg-emerald-500/20 text-emerald-600 rounded transition-colors"
          >
            Call
          </button>
        )}
        <button
          onClick={() => handleEditSale(sale)}
          className="flex-1 px-3 py-2 text-sm bg-indigo-500/20 text-indigo-500 rounded transition-colors"
        >
          Edit
        </button>
      </div>
    </div>
  )

  const renderCustomerCard = (lead) => (
    <div key={lead.id} className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <div className="mb-2">
        <p className="font-semibold text-slate-100">{lead.buyer_name || 'N/A'}</p>
        <p className="text-sm text-slate-400">{lead.buyer_contact || 'No contact'}</p>
      </div>
      <div className="mb-3">
        <p className="text-sm text-slate-400">Partner</p>
        <p className="text-sm text-slate-300">{getPartnerName(lead)}</p>
      </div>
      <div className="flex items-center justify-between mb-3">
        <div>{getStatusBadge(lead.status)}</div>
        <p className="text-sm text-slate-400">
          {lead.created_at ? formatDateDDMMYY(lead.created_at) : 'N/A'}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {lead.buyer_contact && (
          <button
            onClick={() => handleCall(lead.buyer_contact)}
            className="flex-1 px-3 py-2 text-sm bg-emerald-500/20 text-emerald-600 rounded transition-colors"
          >
            Call
          </button>
        )}
        <button
          onClick={() => handleEditLead(lead)}
          className="flex-1 px-3 py-2 text-sm bg-indigo-500/20 text-indigo-500 rounded transition-colors"
        >
          Edit
        </button>
      </div>
    </div>
  )

  if (loading) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 flex items-center justify-center min-h-screen">
        <div className="w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
      </div>
    )
  }

  return (
    <div className="dashboard-page">
      {/* Header */}
      <div className="mb-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="dashboard-title">Assignment</h1>
              <PageDescription />
            </div>
            <RefreshButton onRefresh={refresh} loading={refreshing} />
          </div>
          <div className="grid grid-cols-4 gap-2 w-full lg:w-auto">
            <button
              onClick={() => setIsAddSaleModalOpen(true)}
              aria-label="Assign stock to a partner"
              className="flex h-8 items-center justify-center gap-1.5 px-3 bg-gradient-to-r from-emerald-700 to-emerald-600 hover:from-emerald-600 hover:to-emerald-600 text-[#fbf3d4] text-sm font-medium rounded-lg shadow-lg transition-all"
            >
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              <span>Assign</span>
            </button>
            <button
              onClick={() => setIsAddSaleEntryModalOpen(true)}
              aria-label="Record a sale"
              className="flex h-8 items-center justify-center gap-1.5 px-3 bg-gradient-to-r from-sky-800 to-sky-700 hover:from-sky-700 hover:to-sky-700 text-[#fbf3d4] text-sm font-medium rounded-lg shadow-lg transition-all"
            >
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
              </svg>
              <span>Sale</span>
            </button>
            <button
              onClick={() => setIsAddRetractModalOpen(true)}
              aria-label="Retract units from a partner"
              className="flex h-8 items-center justify-center gap-1.5 px-3 bg-gradient-to-r from-purple-800 to-purple-700 hover:from-purple-700 hover:to-purple-700 text-[#fbf3d4] text-sm font-medium rounded-lg shadow-lg transition-all"
            >
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 12H4" />
              </svg>
              <span>Retract</span>
            </button>
          </div>
        </div>
      </div>


      {/* Available units — the agent's own in-hand stock (admin → agent ledger).
          This is what's available to assign to partners right now. */}
      {agentBalance && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 mb-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-100">Available units</h2>
            <span className="text-sm text-slate-400">Your in-hand stock</span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5">
              <p className="text-sm uppercase tracking-wide text-slate-400">Total</p>
              <p className="font-mono text-2xl font-bold text-emerald-300">{agentBalance.available}</p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5">
              <p className="text-sm uppercase tracking-wide text-slate-400">Multi-Grain</p>
              <p className="font-mono text-2xl font-bold text-slate-100">{agentBalance.byVariant?.multigrain?.available ?? 0}</p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2.5">
              <p className="text-sm uppercase tracking-wide text-slate-400">Plain</p>
              <p className="font-mono text-2xl font-bold text-slate-100">{agentBalance.byVariant?.plain?.available ?? 0}</p>
            </div>
          </div>
        </div>
      )}

      {/* AVAILABLE STOCK — central batches still holding units, with who holds
          them now. Moved here from the Stock/Batches view. Read-only; FIFO
          oldest-first; live countdown. */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 mb-6">
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-slate-100">Available stock</h2>
          <p className="dashboard-subtitle mt-1">
            Central batches & who holds them now · oldest first (FIFO)
          </p>
        </div>
        <div className="max-h-[460px] overflow-auto rounded-lg border border-slate-800">
          <table className="w-full min-w-[48rem] text-left text-sm">
            <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
              <tr className="text-sm uppercase tracking-wide text-slate-400">
                <th className="px-3 py-2 font-medium">Stock #</th>
                <th className="px-3 py-2 font-medium">Edition</th>
                <th className="px-2 py-2 text-right font-medium">Available</th>
                <th className="px-3 py-2 font-medium">Assigned to</th>
                <th className="px-3 py-2 font-medium">Countdown</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {availableBatches.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-left sm:text-left text-slate-400">
                    No stock entries yet.
                  </td>
                </tr>
              ) : (
                availableBatches.map((b) => {
                  const ms = batchMsLeft(b.expiry_at, now)
                  const left = fmtBatchLeft(ms)
                  const expired = ms !== null && ms <= 0
                  return (
                    <tr key={b.id} className={`align-top ${expired ? 'bg-rose-950/20' : ''}`}>
                      <td className="px-3 py-2.5 font-mono text-slate-300">#{b.batch_number}</td>
                      <td className="px-3 py-2.5 text-slate-300">{b.variant_label}</td>
                      <td className="px-2 py-2.5 text-right font-mono font-semibold text-slate-100">
                        {b.quantity_remaining}
                      </td>
                      <td className="px-3 py-2.5">
                        <BatchHoldersCell holders={batchHolders[b.id]} />
                      </td>
                      <td className={`px-3 py-2.5 font-mono ${expired ? 'text-rose-400' : 'text-slate-300'}`}>
                        {left || '—'}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* AGENT — active chain rows (per agent, per batch, per variant). A row
          stays active while the agent holds in-hand stock OR a downstream
          partner still holds unsold units from that agent's batch. Per-batch
          split → a different batch/expiry is a separate row. Read-only. */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 mb-6">
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-slate-100">Agent — active</h2>
          <p className="dashboard-subtitle mt-1">
            In-hand or downstream-held: {agentActiveRows.length} row{agentActiveRows.length === 1 ? '' : 's'}
          </p>
        </div>
        <div className="max-h-[460px] overflow-auto rounded-lg border border-slate-800">
          <table className="w-full min-w-[620px] text-left text-sm">
            <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
              <tr className="text-sm uppercase tracking-wide text-slate-400">
                <th className="px-3 py-2 font-medium">Agent</th>
                <th className="px-3 py-2 font-medium">Edition</th>
                <th className="px-2 py-2 text-right font-medium">In-hand</th>
                <th className="px-2 py-2 text-right font-medium">Partner-held</th>
                <th className="px-2 py-2 text-right font-medium">Total</th>
                <th className="px-3 py-2 font-medium">Expiry</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {agentActiveVisible.map((row) => {
                const ms = row.batch ? batchMsLeft(row.batch.expiry_at, now) : null
                const left = row.batch ? fmtBatchLeft(ms) : null
                return (
                  <tr key={row.key} className="align-top">
                    <td className="px-3 py-2">
                      <p className="font-semibold text-slate-100">{row.agentName}</p>
                      {row.agentContact && <p className="text-sm text-slate-400">{row.agentContact}</p>}
                      {row.batch?.batch_number != null && (
                        <p className="text-sm text-slate-400">Stock #{row.batch.batch_number}</p>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-300">{row.variant_label}</td>
                    <td className="px-2 py-2 text-right font-mono text-slate-200">{row.inHand}</td>
                    <td className="px-2 py-2 text-right font-mono text-slate-200">{row.partnerHeld}</td>
                    <td className="px-2 py-2 text-right font-mono font-semibold text-emerald-300">{row.inHand + row.partnerHeld}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {left ? (
                        <span className={`font-semibold ${saleFreshnessCls(ms)}`}>{left}</span>
                      ) : (
                        <span className="text-slate-400">No expiry</span>
                      )}
                    </td>
                  </tr>
                )
              })}
              {agentActiveRows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No active agent stock.</td>
                </tr>
              )}
            </tbody>
          </table>
          {agentActive.hasMore && <div ref={agentActive.sentinelRef} className="h-6" />}
        </div>
      </div>

      {/* PARTNER — active (one row per assignment/batch). Editable: edit the
          assignment + verify credit payment. Leaves once fully sold/retracted. */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 mb-6">
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-slate-100">Partner — active</h2>
          <p className="dashboard-subtitle mt-1">
            Holding unsold: {partnerActiveRows.length} row{partnerActiveRows.length === 1 ? '' : 's'}
          </p>
        </div>
          <div className="max-h-[460px] overflow-auto rounded-lg border border-slate-800">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
                <tr className="text-sm uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2 font-medium">Partner</th>
                  <th className="px-2 py-2 text-right font-medium">MG</th>
                  <th className="px-2 py-2 text-right font-medium">Plain</th>
                  <th className="px-2 py-2 text-right font-medium">Sold</th>
                  <th className="px-3 py-2 font-medium">Expiry</th>
                  <th className="px-3 py-2 font-medium">Payment</th>
                  <th className="px-3 py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {partnerActiveVisible.map((sale) => {
                  const ms = getSaleMsLeft(sale)
                  const batch = getSaleBatch(sale)
                  const left = batch ? fmtBatchLeft(ms) : null
                  const proof = proofMap[sale.id]
                  const payMeta = sale.payment_status
                    ? {
                        pending: { label: 'On credit', cls: 'border-amber-700 bg-amber-500/10 text-amber-700' },
                        awaiting_verification: { label: 'Awaiting', cls: 'border-sky-700 bg-sky-500/10 text-sky-300' },
                        paid: { label: 'Paid', cls: 'border-emerald-700 bg-emerald-500/10 text-emerald-300' },
                      }[sale.payment_status] || { label: sale.payment_status, cls: 'border-slate-700 bg-slate-800 text-slate-300' }
                    : null
                  return (
                    <tr key={sale.id} className="align-top">
                      <td className="px-3 py-2">
                        <p className="font-semibold text-slate-100">{getPartnerName(sale)}</p>
                        <p className="text-sm text-slate-400">{getPartnerContact(sale) || 'No contact'}</p>
                        <p className="text-sm text-slate-400">
                          {sale.date_of_assignment ? formatDateTimeDDMMYY(sale.date_of_assignment) : 'N/A'}
                        </p>
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-slate-200">{sale.multigrain_assigned || 0}</td>
                      <td className="px-2 py-2 text-right font-mono text-slate-200">{sale.plain_assigned || 0}</td>
                      <td className="px-2 py-2 text-right font-mono text-emerald-300">{sale.units_sold || 0}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {left ? (
                          <span className={`font-semibold ${saleFreshnessCls(ms)}`}>{left}</span>
                        ) : (
                          <span className="text-slate-400">No expiry</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {payMeta ? (
                          <div className="flex flex-col items-start gap-1">
                            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-sm font-medium ${payMeta.cls}`}>
                              {payMeta.label}
                            </span>
                            {sale.amount_owed != null && sale.payment_status !== 'paid' && (
                              <span className="font-mono text-sm text-amber-200">₹{Number(sale.amount_owed).toLocaleString('en-IN')} owed</span>
                            )}
                            <div className="flex flex-wrap gap-1">
                              {proof?.proof_file_path && (
                                <button
                                  onClick={() => viewProof(proof.proof_file_path)}
                                  className="rounded bg-sky-500/20 px-2 py-0.5 text-sm font-medium text-sky-200 transition-colors hover:bg-sky-500/30"
                                >
                                  Proof
                                </button>
                              )}
                              {sale.payment_status !== 'paid' && (
                                <button
                                  onClick={() => handleVerifyPayment(sale)}
                                  disabled={verifyingId === sale.id}
                                  className="rounded bg-emerald-600 px-2 py-0.5 text-sm font-semibold text-[#fbf3d4] transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {verifyingId === sale.id ? '…' : 'Mark paid'}
                                </button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          onClick={() => handleEditSale(sale)}
                          className="rounded bg-indigo-500/20 px-3 py-1 text-indigo-500 transition-colors hover:bg-indigo-500/30"
                        >
                          Edit
                        </button>
                      </td>
                    </tr>
                  )
                })}
                {partnerActiveRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No partner currently holding unsold units.</td>
                  </tr>
                )}
              </tbody>
            </table>
            {partnerActive.hasMore && <div ref={partnerActive.sentinelRef} className="h-6" />}
          </div>
      </div>

      {/* Retracted — units pulled back from partners (units return to the
          handing agent's in-hand stock). Separate proper table. */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 mb-6">
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-slate-100">Retracted</h2>
          <p className="dashboard-subtitle mt-1">Units pulled back: {retractedSales.length}</p>
        </div>
        <div className="max-h-[420px] overflow-auto rounded-lg border border-slate-800">
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
                <tr className="text-sm uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2 font-medium">Partner</th>
                  <th className="px-2 py-2 text-right font-medium">MG</th>
                  <th className="px-2 py-2 text-right font-medium">Plain</th>
                  <th className="px-2 py-2 text-right font-medium">Total</th>
                  <th className="px-3 py-2 font-medium">Reason</th>
                  <th className="px-3 py-2 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {retractedSales.map((sale) => {
                  const total =
                    sale.retracted_units ||
                    (sale.multigrain_retracted || 0) + (sale.plain_retracted || 0)
                  return (
                    <tr key={sale.id} className="align-top">
                      <td className="px-3 py-2">
                        <p className="font-semibold text-slate-100">{getPartnerName(sale)}</p>
                        <p className="text-sm text-slate-400">{getPartnerContact(sale) || 'No contact'}</p>
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-purple-200">{sale.multigrain_retracted || 0}</td>
                      <td className="px-2 py-2 text-right font-mono text-purple-200">{sale.plain_retracted || 0}</td>
                      <td className="px-2 py-2 text-right font-mono font-semibold text-purple-200">{total}</td>
                      <td className="px-3 py-2 text-slate-300">
                        <p className="capitalize">{sale.retract_reason || '—'}</p>
                        {sale.retract_notes && <p className="text-sm text-slate-400">{sale.retract_notes}</p>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-400">
                        {sale.retract_date
                          ? formatDateTimeDDMMYY(sale.retract_date)
                          : sale.date_of_assignment
                            ? formatDateDDMMYY(sale.date_of_assignment)
                            : 'N/A'}
                      </td>
                    </tr>
                  )
                })}
                {retractedSales.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No retracted units.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
      </div>

      {/* HISTORY — read-only past chain rows. Dropdown switches between the
          agent view (closed agent batches) and the partner view (sold /
          retracted assignments). Infinite scroll, newest first. */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 sm:p-6 mb-8">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">History</h2>
            <p className="dashboard-subtitle mt-1">
              {historyMode === 'agent'
                ? 'Closed agent batches'
                : historyMode === 'partner'
                  ? 'Sold / retracted partner assignments'
                  : historyMode === 'retracted'
                    ? 'Units pulled back'
                    : 'Lifecycle per batch'}{' '}
              · {historyList.length}
            </p>
          </div>
          <select
            value={historyMode}
            onChange={(e) => setHistoryMode(e.target.value)}
            className="w-full sm:w-auto px-4 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="agent">Agent</option>
            <option value="partner">Partner</option>
            <option value="retracted">Retracted</option>
            <option value="batch">Stock</option>
          </select>
        </div>
        <div className="max-h-[520px] overflow-auto rounded-lg border border-slate-800">
          {historyMode === 'agent' ? (
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
                <tr className="text-sm uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2 font-medium">Agent</th>
                  <th className="px-3 py-2 font-medium">Edition</th>
                  <th className="px-2 py-2 text-right font-medium">Sold</th>
                  <th className="px-2 py-2 text-right font-medium">Retracted</th>
                  <th className="px-3 py-2 font-medium">Closed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {agentHistoryVisible.map((row) => (
                  <tr key={row.key} className="align-top">
                    <td className="px-3 py-2">
                      <p className="font-semibold text-slate-100">{row.agentName}</p>
                      {row.batch?.batch_number != null && (
                        <p className="text-sm text-slate-400">Stock #{row.batch.batch_number}</p>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-300">{row.variant_label}</td>
                    <td className="px-2 py-2 text-right font-mono text-emerald-300">{row.sold}</td>
                    <td className="px-2 py-2 text-right font-mono text-purple-200">{row.retracted}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-400">
                      {row.lastDate ? formatDateDDMMYY(new Date(row.lastDate).toISOString()) : 'N/A'}
                    </td>
                  </tr>
                ))}
                {agentHistoryRows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No closed agent batches yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : historyMode === 'partner' ? (
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
                <tr className="text-sm uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2 font-medium">Partner</th>
                  <th className="px-2 py-2 text-right font-medium">MG</th>
                  <th className="px-2 py-2 text-right font-medium">Plain</th>
                  <th className="px-2 py-2 text-right font-medium">Sold</th>
                  <th className="px-2 py-2 text-right font-medium">Retracted</th>
                  <th className="px-3 py-2 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {partnerHistoryVisible.map((sale) => (
                  <tr key={sale.id} className="align-top">
                    <td className="px-3 py-2">
                      <p className="font-semibold text-slate-100">{getPartnerName(sale)}</p>
                      <p className="text-sm text-slate-400">{getPartnerContact(sale) || 'No contact'}</p>
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-slate-200">{sale.multigrain_assigned || 0}</td>
                    <td className="px-2 py-2 text-right font-mono text-slate-200">{sale.plain_assigned || 0}</td>
                    <td className="px-2 py-2 text-right font-mono text-emerald-300">{sale.units_sold || 0}</td>
                    <td className="px-2 py-2 text-right font-mono text-purple-200">{sale.retracted_units || 0}</td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-400">
                      {sale.purchase_date
                        ? formatDateDDMMYY(sale.purchase_date)
                        : sale.retract_date
                          ? formatDateTimeDDMMYY(sale.retract_date)
                          : sale.date_of_assignment
                            ? formatDateDDMMYY(sale.date_of_assignment)
                            : 'N/A'}
                    </td>
                  </tr>
                ))}
                {partnerHistoryRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No sold or retracted assignments yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : historyMode === 'retracted' ? (
            <table className="w-full min-w-[600px] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
                <tr className="text-sm uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2 font-medium">Partner</th>
                  <th className="px-2 py-2 text-right font-medium">MG</th>
                  <th className="px-2 py-2 text-right font-medium">Plain</th>
                  <th className="px-2 py-2 text-right font-medium">Total</th>
                  <th className="px-3 py-2 font-medium">Reason</th>
                  <th className="px-3 py-2 font-medium">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {retractedHistoryVisible.map((sale) => {
                  const total =
                    sale.retracted_units ||
                    (sale.multigrain_retracted || 0) + (sale.plain_retracted || 0)
                  return (
                    <tr key={sale.id} className="align-top">
                      <td className="px-3 py-2">
                        <p className="font-semibold text-slate-100">{getPartnerName(sale)}</p>
                        <p className="text-sm text-slate-400">{getPartnerContact(sale) || 'No contact'}</p>
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-purple-200">{sale.multigrain_retracted || 0}</td>
                      <td className="px-2 py-2 text-right font-mono text-purple-200">{sale.plain_retracted || 0}</td>
                      <td className="px-2 py-2 text-right font-mono font-semibold text-purple-200">{total}</td>
                      <td className="px-3 py-2 text-slate-300">
                        <p className="capitalize">{sale.retract_reason || '—'}</p>
                        {sale.retract_notes && <p className="text-sm text-slate-400">{sale.retract_notes}</p>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-400">
                        {sale.retract_date
                          ? formatDateTimeDDMMYY(sale.retract_date)
                          : sale.date_of_assignment
                            ? formatDateDDMMYY(sale.date_of_assignment)
                            : 'N/A'}
                      </td>
                    </tr>
                  )
                })}
                {retractedSales.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No retracted units.</td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
            <table className="w-full min-w-[48rem] text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-950/90 backdrop-blur">
                <tr className="text-sm uppercase tracking-wide text-slate-400">
                  <th className="px-3 py-2 font-medium">Stock #</th>
                  <th className="px-3 py-2 font-medium">Edition</th>
                  <th className="px-2 py-2 text-right font-medium">Sent</th>
                  <th className="px-2 py-2 text-right font-medium">In central</th>
                  <th className="px-2 py-2 text-right font-medium">Held now</th>
                  <th className="px-2 py-2 text-right font-medium">Sold</th>
                  <th className="px-2 py-2 text-right font-medium">Retracted</th>
                  <th className="px-3 py-2 font-medium">Countdown</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {batchHistoryVisible.map((b) => {
                  const ms = batchMsLeft(b.expiry_at, now)
                  const left = fmtBatchLeft(ms)
                  const expired = ms !== null && ms <= 0
                  return (
                    <tr key={b.id} className={`align-top ${expired ? 'bg-rose-950/20' : ''}`}>
                      <td className="px-3 py-2.5 font-mono text-slate-300">#{b.batch_number}</td>
                      <td className="px-3 py-2.5 text-slate-300">{b.variant_label}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-slate-100">{b.quantity}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-slate-300">{b.quantity_remaining}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-emerald-300">{b.heldNow}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-emerald-300">{b.sold}</td>
                      <td className="px-2 py-2.5 text-right font-mono text-purple-200">{b.retracted}</td>
                      <td className={`px-3 py-2.5 font-mono ${expired ? 'text-rose-400' : 'text-slate-300'}`}>
                        {left || '—'}
                      </td>
                    </tr>
                  )
                })}
                {batchHistoryRows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-3 py-6 text-left sm:text-left text-sm text-slate-400">No stock entries yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
          {history.hasMore && <div ref={history.sentinelRef} className="h-6" />}
        </div>
      </div>

      {/* Add/Edit Lead Modal */}
      <Modal
        isOpen={isAddModalOpen}
        onClose={handleCloseModal}
        title={editingLeadId ? 'Edit Lead' : isAdmin ? 'Add New Lead' : 'Add Customer'}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleSaveLead()
          }}
        >
          {/* Partner linkage + status are an admin concern. Agents only log the
              customer (name + contact); it goes to admin with no partner. */}
          {(isAdmin || editingLeadId) && (
            <>
              <FormField
                label="Partner"
                type="select"
                value={leadFormData.trainer_id}
                onChange={(value) => {
                  const selectedTrainer = trainers.find(t => t.id === value)
                  setLeadFormData({
                    ...leadFormData,
                    trainer_id: value,
                    trainer_contact: selectedTrainer?.contact || leadFormData.trainer_contact,
                  })
                }}
                options={trainers.map((t) => ({ value: t.id, label: t.name }))}
              />
              <FormField
                label="Partner Contact"
                value={leadFormData.trainer_contact}
                onChange={(value) => setLeadFormData({ ...leadFormData, trainer_contact: value })}
                placeholder="Enter trainer contact (phone/email)"
              />
            </>
          )}
          <FormField
            label="Customer Name"
            value={leadFormData.buyer_name}
            onChange={(value) => setLeadFormData({ ...leadFormData, buyer_name: value })}
            placeholder="Enter customer name"
            required
          />
          <FormField
            label="Customer Contact"
            value={leadFormData.buyer_contact}
            onChange={(value) => setLeadFormData({ ...leadFormData, buyer_contact: value })}
            placeholder="Enter customer contact (phone/email)"
          />
          {(isAdmin || editingLeadId) && (
            <FormField
              label="Status"
              type="select"
              value={leadFormData.status}
              onChange={(value) => setLeadFormData({ ...leadFormData, status: value })}
              options={[
                { value: 'new', label: 'New' },
                { value: 'converted', label: 'Converted' },
                { value: 'lost', label: 'Lost' },
              ]}
            />
          )}

          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            {editingLeadId && (
              <button
                type="button"
                onClick={async () => {
                  if (confirm('Are you sure you want to delete this lead? This action cannot be undone.')) {
                    await handleDeleteLead(editingLeadId)
                    handleCloseModal()
                  }
                }}
                className="w-full sm:w-auto px-4 py-2 bg-rose-600 hover:bg-rose-500 text-[#fbf3d4] rounded-lg transition-colors font-medium"
              >
                Delete
              </button>
            )}
            <button
              type="button"
              onClick={handleCloseModal}
              className="flex-1 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-[#fbf3d4] rounded-lg transition-colors font-medium"
            >
              {editingLeadId ? 'Update' : 'Add'} {isAdmin || editingLeadId ? 'Lead' : 'Customer'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Add/Edit Sale Modal */}
      <Modal
        isOpen={isAddSaleModalOpen}
        onClose={handleCloseSaleModal}
        title={editingSaleId ? 'Edit Assignment' : 'Assign'}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleSaveSale()
          }}
        >
          <FormField
            label="Partner"
            type="select"
            value={saleFormData.trainer_id}
            onChange={(value) => setSaleFormData({ ...saleFormData, trainer_id: value })}
            options={trainers.map((t) => ({ value: t.id, label: t.name }))}
            required
          />

          {/* Per-variant assignment — either can be 0, at least one must be > 0.
              For an AGENT (sales) creating a new assignment, the wheels are
              capped to that agent's available batch stock per variant (admin is
              uncapped; editing an existing row is a direct update, not capped). */}
          {(() => {
            const isEditing = !!editingSaleId
            const mgAvail = agentBalance?.byVariant?.multigrain?.available ?? 0
            const plAvail = agentBalance?.byVariant?.plain?.available ?? 0
            const capMg = !isAdmin && !isEditing ? mgAvail : 100
            const capPl = !isAdmin && !isEditing ? plAvail : 100
            return (
              <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <NumberStepper
                  label={`Multi-Grain${prices?.multigrain != null ? ` (₹${prices.multigrain})` : ''}`}
                  value={saleFormData.multigrain_assigned}
                  onChange={(value) => setSaleFormData({ ...saleFormData, multigrain_assigned: value })}
                  max={capMg}
                  hint={!isAdmin && !isEditing ? `${mgAvail} available` : undefined}
                />
                <NumberStepper
                  label={`Plain${prices?.plain != null ? ` (₹${prices.plain})` : ''}`}
                  value={saleFormData.plain_assigned}
                  onChange={(value) => setSaleFormData({ ...saleFormData, plain_assigned: value })}
                  max={capPl}
                  hint={!isAdmin && !isEditing ? `${plAvail} available` : undefined}
                />
              </div>
            )
          })()}

          {/* Live total preview */}
          {(() => {
            const mg = parseInt(saleFormData.multigrain_assigned) || 0
            const pl = parseInt(saleFormData.plain_assigned) || 0
            const totalUnits = mg + pl
            const mgP = prices?.multigrain ?? 0
            const plP = prices?.plain ?? 0
            const totalValue = mg * mgP + pl * plP
            return (
              <div className="mb-4 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2.5">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-300">Total Units</span>
                  <span className="font-semibold text-slate-100">
                    {totalUnits} <span className="text-sm font-normal text-slate-400">({mg} Multi-Grain + {pl} Plain)</span>
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-sm">
                  <span className="text-slate-300">Total Value</span>
                  <span className="font-mono font-semibold text-emerald-300">₹{totalValue.toLocaleString()}</span>
                </div>
              </div>
            )
          })()}

          {/* Payment: Credit (default) or Paid. Credit tracks an amount owed to
              the company based on the partner's margin %; Paid settles now. */}
          {!editingSaleId && (() => {
            const mg = parseInt(saleFormData.multigrain_assigned) || 0
            const pl = parseInt(saleFormData.plain_assigned) || 0
            const mgP = prices?.multigrain ?? 0
            const plP = prices?.plain ?? 0
            const gross = mg * mgP + pl * plP
            const partner = trainers.find((t) => t.id === saleFormData.trainer_id)
            const clampPct = (v) => Math.min(100, Math.max(0, Number(v) || 0))
            const mgMargin = clampPct(partner?.margin_percent_multigrain ?? partner?.margin_percent)
            const plMargin = clampPct(partner?.margin_percent_plain ?? partner?.margin_percent)
            const mgSet = partner?.margin_percent_multigrain != null || partner?.margin_percent != null
            const plSet = partner?.margin_percent_plain != null || partner?.margin_percent != null
            const owed = Math.round(
              mg * mgP * (100 - mgMargin) +
              pl * plP * (100 - plMargin)
            ) / 100
            const isCredit = saleFormData.payment_method !== 'paid'
            return (
              <div className="mb-4">
                <label className="block text-sm font-medium text-slate-300 mb-2">Payment</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setSaleFormData({ ...saleFormData, payment_method: 'credit' })}
                    className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                      isCredit
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-700'
                        : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    On Credit
                  </button>
                  <button
                    type="button"
                    onClick={() => setSaleFormData({ ...saleFormData, payment_method: 'paid' })}
                    className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                      !isCredit
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-600'
                        : 'border-slate-700 bg-slate-800 text-slate-400 hover:bg-slate-700'
                    }`}
                  >
                    Paid now
                  </button>
                </div>
                {isCredit && (
                  <div className="mt-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-sm">
                    {mg > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-300">Multi-Grain margin</span>
                        <span className="font-semibold text-slate-100">{mgSet ? `${mgMargin}%` : '0% (not set)'}</span>
                      </div>
                    )}
                    {pl > 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-300">Plain margin</span>
                        <span className="font-semibold text-slate-100">{plSet ? `${plMargin}%` : '0% (not set)'}</span>
                      </div>
                    )}
                    <div className="mt-1 flex items-center justify-between">
                      <span className="text-slate-300">Owed to company</span>
                      <span className="font-mono font-semibold text-amber-200">₹{owed.toLocaleString()}</span>
                    </div>
                  </div>
                )}
              </div>
            )
          })()}

          {/* Units Sold (only show when editing) */}
          {editingSaleId && (() => {
            const unitsAssigned =
              (parseInt(saleFormData.multigrain_assigned) || 0) +
              (parseInt(saleFormData.plain_assigned) || 0)
            const retractedUnits = parseInt(saleFormData.retracted_units) || 0
            const maxSold = Math.max(0, unitsAssigned - retractedUnits)
            return (
              <div className="mb-3">
                <NumberStepper
                  label="Units Sold"
                  hint={`Max: ${maxSold}`}
                  value={saleFormData.units_sold}
                  onChange={(value) => setSaleFormData({ ...saleFormData, units_sold: value })}
                  max={maxSold}
                />
              </div>
            )
          })()}

          {/* Date & Time of Assignment — shelf life is counted from this exact moment */}
          <div className="mb-4">
            <label className="block text-sm font-medium text-slate-300 mb-2">
              Date &amp; Time of Assignment
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="date"
                value={saleFormData.date_of_assignment}
                onChange={(e) => setSaleFormData({ ...saleFormData, date_of_assignment: e.target.value })}
                className="dashboard-input"
                aria-label="Date of assignment"
              />
              <input
                type="time"
                value={saleFormData.time_of_assignment}
                onChange={(e) => setSaleFormData({ ...saleFormData, time_of_assignment: e.target.value })}
                className="dashboard-input"
                aria-label="Time of assignment"
              />
            </div>
            <p className="mt-1.5 text-sm text-slate-400">
              {formatDateTimeDDMMYY(combineDateTime(saleFormData.date_of_assignment, saleFormData.time_of_assignment))}
            </p>
          </div>

          {/* Retracted Units (only show when editing) */}
          {editingSaleId && (() => {
            const totalAssigned =
              (parseInt(saleFormData.multigrain_assigned) || 0) +
              (parseInt(saleFormData.plain_assigned) || 0)
            return (
            <div className="mb-4">
              <label className="block text-sm font-medium text-slate-300 mb-2">
                Retracted Units
                <span className="ml-2 text-sm text-[#7e22ce]">(units returned to company)</span>
              </label>
              <NumberStepper
                hint={`Max: ${totalAssigned}`}
                value={saleFormData.retracted_units}
                onChange={(value) => setSaleFormData({ ...saleFormData, retracted_units: value })}
                max={totalAssigned}
              />
              {(parseInt(saleFormData.retracted_units) || 0) > 0 && (
                <div className="mt-2 p-2 bg-purple-500/10 border border-purple-500/30 rounded-lg">
                  <p className="text-sm text-[#7e22ce]">
                    Retracted: {saleFormData.retracted_units} units ({totalAssigned > 0 ? (((parseInt(saleFormData.retracted_units) || 0) / totalAssigned) * 100).toFixed(0) : 0}% of assigned)
                  </p>
                </div>
              )}
            </div>
            )
          })()}

          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            {editingSaleId && (
              <button
                type="button"
                onClick={async () => {
                  if (confirm('Are you sure you want to delete this sale?')) {
                    await handleDeleteSale(editingSaleId)
                    handleCloseSaleModal()
                  }
                }}
                className="w-full sm:w-auto px-4 py-2 bg-rose-600 hover:bg-rose-500 text-[#fbf3d4] rounded-lg transition-colors font-medium"
              >
                Delete
              </button>
            )}
            <button
              type="button"
              onClick={handleCloseSaleModal}
              className="flex-1 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={((parseInt(saleFormData.multigrain_assigned) || 0) + (parseInt(saleFormData.plain_assigned) || 0)) <= 0}
              className="flex-1 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-[#fbf3d4] rounded-lg transition-colors font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {editingSaleId ? 'Update Assignment' : 'Assign'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Add Partner Modal */}
      <Modal
        isOpen={isAddTrainerModalOpen}
        onClose={handleCloseTrainerModal}
        title={editingTrainerId ? "Edit Partner" : "Add New Partner"}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleSaveTrainer()
          }}
        >
          <FormField
            label="Partner Name"
            value={trainerFormData.name}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, name: value })}
            placeholder="Enter trainer name"
            required
          />
          <FormField
            label="Contact"
            value={trainerFormData.contact}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, contact: value })}
            placeholder="Enter contact number or email"
          />
          <FormField
            label="Joining Date"
            type="date"
            value={trainerFormData.joining_date}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, joining_date: value })}
          />
          <FormField
            label="Notes"
            type="textarea"
            value={trainerFormData.notes}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, notes: value })}
            placeholder="Enter any additional notes or information about the trainer"
          />

          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            <button
              type="button"
              onClick={handleCloseTrainerModal}
              className="flex-1 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-1 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-[#fbf3d4] rounded-lg transition-colors font-medium"
            >
              {editingTrainerId ? 'Update' : 'Add'} Partner
            </button>
          </div>
        </form>
      </Modal>

      {/* Add Sale Modal */}
      <Modal
        isOpen={isAddSaleEntryModalOpen}
        onClose={handleCloseSaleEntryModal}
        title="Add Sale"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleSaveSaleEntry()
          }}
        >
          <FormField
            label="Partner"
            type="select"
            value={saleEntryFormData.trainer_id}
            onChange={(value) => {
              setSaleEntryFormData({
                ...saleEntryFormData,
                trainer_id: value,
                units: '',
              })
            }}
            options={trainers.map((trainer) => ({
              value: trainer.id,
              label: `${trainer.name}${trainer.contact ? ` - ${trainer.contact}` : ''}`,
            }))}
            required
          />

          <FormField
            label="Variant"
            type="select"
            value={saleEntryFormData.variant}
            onChange={(value) => setSaleEntryFormData({ ...saleEntryFormData, variant: value, units: '' })}
            options={[
              { value: 'multigrain', label: 'Multi-Grain' },
              { value: 'plain', label: 'Plain' },
            ]}
            required
          />

          {saleEntryFormData.trainer_id && (
            <div className="mb-4 p-3 bg-slate-800 rounded-lg">
              <p className="text-sm text-slate-400 mb-1">Partner in-hand:</p>
              <p className="text-sm text-emerald-300">
                {saleEntryPartnerAvailable === null
                  ? 'Loading…'
                  : `${saleEntryPartnerAvailable} × ${saleEntryFormData.variant === 'plain' ? 'Plain' : 'Multi-Grain'}`}
              </p>
            </div>
          )}

          <div className="mb-3">
            <NumberStepper
              label="Units Sold"
              hint={saleEntryPartnerAvailable !== null ? `Max: ${saleEntryPartnerAvailable}` : undefined}
              value={saleEntryFormData.units}
              onChange={(value) => setSaleEntryFormData({ ...saleEntryFormData, units: value })}
              max={saleEntryPartnerAvailable ?? 100}
            />
          </div>

          <FormField
            label="Buyer Name"
            value={saleEntryFormData.buyer_name}
            onChange={(value) => setSaleEntryFormData({ ...saleEntryFormData, buyer_name: value })}
            placeholder="e.g. Ravi Kumar"
            required
          />
          <FormField
            label="Buyer Contact"
            type="tel"
            value={saleEntryFormData.buyer_contact}
            onChange={(value) =>
              setSaleEntryFormData({
                ...saleEntryFormData,
                buyer_contact: value.replace(/\D/g, '').slice(0, 10),
              })
            }
            placeholder="10-digit mobile number"
            required
            error={
              saleEntryFormData.buyer_contact && !PHONE_RE.test(saleEntryFormData.buyer_contact.trim())
                ? 'Enter a valid 10-digit number.'
                : undefined
            }
          />
          <FormField
            label="Buyer Location"
            value={saleEntryFormData.buyer_location}
            onChange={(value) => setSaleEntryFormData({ ...saleEntryFormData, buyer_location: value })}
            placeholder="Area / landmark (optional)"
          />
          <FormField
            label="Notes (optional)"
            type="textarea"
            value={saleEntryFormData.notes}
            onChange={(value) => setSaleEntryFormData({ ...saleEntryFormData, notes: value })}
            placeholder="Any additional details"
          />

          {/* Live-price preview so the agent sees exactly what will be stamped
              on the sale row (matches the RPC's p_unit_price arg). */}
          {saleEntryFormData.variant && prices && (
            <div className="mb-3 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-sm text-slate-300">
              Unit price: ₹{prices[saleEntryFormData.variant] ?? '—'} · Line total: ₹
              {((parseInt(saleEntryFormData.units) || 0) *
                (prices[saleEntryFormData.variant] || 0)).toLocaleString()}
            </div>
          )}

          {saleEntryFormData.trainer_id && saleEntryPartnerAvailable === 0 && (
            <div className="mb-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
              Partner has 0 × {saleEntryFormData.variant === 'plain' ? 'Plain' : 'Multi-Grain'} in hand — nothing to sell.
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            <button
              type="button"
              onClick={handleCloseSaleEntryModal}
              className="flex-1 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                !prices ||
                !saleEntryFormData.trainer_id ||
                !saleEntryFormData.variant ||
                !parseInt(saleEntryFormData.units) ||
                saleEntryPartnerAvailable === 0 ||
                (saleEntryPartnerAvailable !== null && parseInt(saleEntryFormData.units) > saleEntryPartnerAvailable) ||
                !saleEntryFormData.buyer_name.trim() ||
                !PHONE_RE.test(saleEntryFormData.buyer_contact.trim())
              }
              className="flex-1 px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-[#fbf3d4] rounded-lg transition-colors font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              Add Sale
            </button>
          </div>
        </form>
      </Modal>

      {/* Add Retract Modal */}
      <Modal
        isOpen={isAddRetractModalOpen}
        onClose={handleCloseRetractModal}
        title="Add Retract"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            handleSaveRetractEntry()
          }}
        >
          {/* Admin can retract from a PARTNER (default) or an AGENT. Agents
              only ever retract from their partners (no toggle shown). */}
          {isAdmin && (
            <div className="mb-4">
              <p className="mb-1.5 text-sm uppercase tracking-wide text-slate-400">Retract from</p>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: 'partner', label: 'Partner' },
                  { value: 'agent', label: 'Agent' },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setRetractFormData((p) => ({ ...p, target: opt.value, units: '' }))}
                    className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                      retractFormData.target === opt.value
                        ? 'border-purple-500 bg-purple-500/15 text-purple-200'
                        : 'border-slate-800 bg-slate-950/40 text-slate-400 hover:bg-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* ---- AGENT target (admin only): always returns to central ---- */}
          {isAdmin && retractFormData.target === 'agent' ? (
            <>
              <FormField
                label="Agent"
                type="select"
                value={retractFormData.agent_id}
                onChange={(value) => setRetractFormData({ ...retractFormData, agent_id: value, batch_id: '', units: '' })}
                options={Object.values(agentById)
                  .filter((a) => (agentHoldingsByAgent[a.id] || []).some((l) => l.batch?.id && (l.units || 0) > 0))
                  .map((a) => ({ value: a.id, label: `${a.name}${a.contact ? ` - ${a.contact}` : ''}` }))}
                required
              />

              {retractFormData.agent_id && (
                <FormField
                  label="In-hand Batch Lot"
                  type="select"
                  value={retractFormData.batch_id}
                  onChange={(value) => {
                    const lots = agentHoldingsByAgent[retractFormData.agent_id] || []
                    const lot = lots.find((l) => (l.batch?.id || '') === value)
                    setRetractFormData((p) => ({ ...p, batch_id: value, variant: lot?.variant || p.variant, units: '' }))
                  }}
                  options={(agentHoldingsByAgent[retractFormData.agent_id] || [])
                    .filter((l) => l.batch?.id && (l.units || 0) > 0)
                    .map((l) => ({
                      value: l.batch.id,
                      label: `${l.variant_label} · Batch #${l.batch.batch_number} · ${l.units} in-hand${l.batch.expiry_at ? ` · ${fmtBatchLeft(batchMsLeft(l.batch.expiry_at, now)) || 'Expired'}` : ''}`,
                    }))}
                  required
                />
              )}

              <div className="mb-4 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3">
                <p className="text-sm text-amber-200">Destination: Central stock</p>
                <p className="mt-0.5 text-sm text-slate-400">Units are restored to the originating batch (keeps its expiry clock) and removed from the agent's in-hand.</p>
              </div>

              {(() => {
                const lots = agentHoldingsByAgent[retractFormData.agent_id] || []
                const lot = lots.find((l) => (l.batch?.id || '') === retractFormData.batch_id)
                const maxUnits = lot ? lot.units || 0 : 100
                return (
                  <div className="mb-3">
                    <NumberStepper
                      label="Retracted Units"
                      hint={lot ? `Max: ${maxUnits}` : undefined}
                      value={retractFormData.units}
                      onChange={(value) => setRetractFormData({ ...retractFormData, units: value })}
                      max={maxUnits}
                    />
                  </div>
                )
              })()}
            </>
          ) : (
            <>
              {/* ---- PARTNER target ---- */}
              <FormField
                label="Partner"
                type="select"
                value={retractFormData.trainer_id}
                onChange={(value) => {
                  setRetractFormData({
                    ...retractFormData,
                    trainer_id: value,
                    sale_id: '',
                  })
                }}
                options={trainers.map((trainer) => ({
                  value: trainer.id,
                  label: `${trainer.name}${trainer.contact ? ` - ${trainer.contact}` : ''}`,
                }))}
                required
              />

              {/* Per-sale Active Shipment picker only makes sense for the
                  central-restore path (retract_sale_to_central operates on a
                  single sales row). The default agent-return path uses the
                  aggregate bounded-retract RPC, which walks FIFO across sources
                  server-side and has no per-sale UI to pick. */}
              {retractFormData.trainer_id && retractFormData.destination === 'central' && isAdmin && (
                <FormField
                  label="Active Shipment"
                  type="select"
                  value={retractFormData.sale_id}
                  onChange={(value) => setRetractFormData({ ...retractFormData, sale_id: value })}
                  options={getTrainerActiveSales(retractFormData.trainer_id).map((sale) => {
                    const retractedUnits = sale.retracted_units || 0
                    const remainingUnsold = getRemainingUnsoldUnits(sale)
                    return {
                      value: sale.id,
                      label: `${sale.units_assigned} assigned (${sale.units_sold || 0} sold, ${retractedUnits} retracted, ${remainingUnsold} remaining) - ${sale.date_of_assignment ? formatDateDDMMYY(sale.date_of_assignment) : 'N/A'}`,
                    }
                  })}
                  required
                />
              )}

              {retractFormData.destination === 'central' && isAdmin && retractFormData.sale_id && (() => {
                const selectedSale = sales.find(s => s.id === retractFormData.sale_id)
                const retractedUnits = selectedSale?.retracted_units || 0
                const remainingUnsold = getRemainingUnsoldUnits(selectedSale)
                return (
                  <div className="mb-4 p-3 bg-slate-800 rounded-lg">
                    <p className="text-sm text-slate-400 mb-1">Active Shipment Details:</p>
                    <p className="text-sm text-slate-100">Units Assigned: {selectedSale?.units_assigned || 0}</p>
                    <p className="text-sm text-slate-100">Units Sold: {selectedSale?.units_sold || 0}</p>
                    <p className="text-sm text-[#7e22ce]">Already Retracted: {retractedUnits}</p>
                    <p className="text-sm text-emerald-300">Remaining Unsold: {remainingUnsold}</p>
                  </div>
                )
              })()}

              <FormField
                label="Variant"
                type="select"
                value={retractFormData.variant}
                onChange={(value) => setRetractFormData({ ...retractFormData, variant: value })}
                options={[
                  { value: 'multigrain', label: 'Multi-Grain' },
                  { value: 'plain', label: 'Plain' },
                ]}
                required
              />

              {/* Admin chooses where the partner's unsold units go (rule 3).
                  Agents always return them to themselves (no choice shown). */}
              {isAdmin && (
                <div className="mb-4">
                  <p className="mb-1.5 text-sm uppercase tracking-wide text-slate-400">Return to</p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {[
                      { value: 'agent', label: 'Agent', hint: "Back to the agent's in-hand" },
                      { value: 'central', label: 'Central stock', hint: 'Restore to the originating batch' },
                    ].map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setRetractFormData((p) => ({ ...p, destination: opt.value }))}
                        className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                          retractFormData.destination === opt.value
                            ? 'border-emerald-500 bg-emerald-500/10'
                            : 'border-slate-800 bg-slate-950/40 hover:bg-slate-800'
                        }`}
                      >
                        <p className={`text-sm font-medium ${retractFormData.destination === opt.value ? 'text-emerald-300' : 'text-slate-300'}`}>{opt.label}</p>
                        <p className="text-sm text-slate-400">{opt.hint}</p>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Partner variant-scoped in-hand aggregate — the same formula
                  the atomic retract RPC uses to enforce the cap. */}
              {retractFormData.destination === 'agent' && retractFormData.trainer_id && (
                <div className="mb-4 p-3 bg-slate-800 rounded-lg">
                  <p className="text-sm text-slate-400 mb-1">Partner in-hand:</p>
                  <p className="text-sm text-emerald-300">
                    {partnerAvailable === null
                      ? 'Loading…'
                      : `${partnerAvailable} × ${retractFormData.variant === 'multigrain' ? 'Multi-Grain' : 'Plain'} available across all shipments`}
                  </p>
                  <p className="text-sm text-slate-400 mt-1">FIFO walk across the partner's active shipments oldest-first.</p>
                </div>
              )}

              {(() => {
                const isCentral = retractFormData.destination === 'central'
                const selectedSale = isCentral && retractFormData.sale_id ? sales.find(s => s.id === retractFormData.sale_id) : null
                const maxUnits = isCentral
                  ? (selectedSale ? getRemainingUnsoldUnits(selectedSale) : 100)
                  : (partnerAvailable ?? 100)
                const hint = isCentral
                  ? (selectedSale ? `Max: ${maxUnits}` : undefined)
                  : (partnerAvailable === null ? undefined : `Max: ${maxUnits}`)
                return (
                  <div className="mb-3">
                    <NumberStepper
                      label="Retracted Units"
                      hint={hint}
                      value={retractFormData.units}
                      onChange={(value) => setRetractFormData({ ...retractFormData, units: value })}
                      max={maxUnits}
                    />
                  </div>
                )
              })()}
            </>
          )}

          <FormField
            label="Reason"
            type="select"
            value={retractFormData.reason}
            onChange={(value) => setRetractFormData({ ...retractFormData, reason: value })}
            options={[
              { value: 'damaged',         label: 'Damaged' },
              { value: 'expired',         label: 'Expired' },
              { value: 'customer_return', label: 'Customer Return' },
              { value: 'unsold',          label: 'Unsold' },
              { value: 'other',           label: 'Other' },
            ]}
            required
          />

          <FormField
            label="Notes"
            type="textarea"
            value={retractFormData.notes}
            onChange={(value) => setRetractFormData({ ...retractFormData, notes: value })}
            placeholder="Why is this product being returned?"
          />

          {retractFormData.target === 'partner' && retractFormData.destination === 'agent' && retractFormData.trainer_id && partnerAvailable === 0 && (
            <div className="mb-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
              Partner has 0 × {retractFormData.variant === 'plain' ? 'Plain' : 'Multi-Grain'} in hand — nothing to retract.
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3 mt-6">
            <button
              type="button"
              onClick={handleCloseRetractModal}
              className="flex-1 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                retractFormData.target === 'partner' &&
                retractFormData.destination === 'agent' &&
                (partnerAvailable === 0 ||
                  (partnerAvailable !== null && parseInt(retractFormData.units) > partnerAvailable) ||
                  !parseInt(retractFormData.units))
              }
              className="flex-1 px-4 py-2 bg-purple-600 hover:bg-purple-500 text-[#fbf3d4] rounded-lg transition-colors font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              Add Retract
            </button>
          </div>
        </form>
      </Modal>


      <RefreshStatus pullDistance={pullDistance} refreshing={refreshing} at={lastUpdated} onRefresh={refresh} />
    </div>
  )
}
