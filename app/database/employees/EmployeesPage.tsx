'use client'

import { useState, useRef, useCallback, useMemo } from 'react'
import { AgGridReact } from 'ag-grid-react'
import {
  ModuleRegistry, AllCommunityModule, type ColDef, type CellValueChangedEvent, type GetRowIdParams,
} from 'ag-grid-community'
import { airtableGridTheme, GRID_ROW_HEIGHT, GRID_HEADER_HEIGHT } from '@/lib/grid-theme'
import { supabase } from '@/lib/supabase'
import { useCompany } from '@/lib/company-context'
import type { Employee } from '@/lib/types'
import { getJobColorConfig } from '@/lib/types'
import { cn } from '@/lib/utils'
import { KINDS, kindOf, type Kind } from '@/app/daily/ManageGroupsDialog'

ModuleRegistry.registerModules([AllCommunityModule])

// ── Add employee form ──────────────────────────────────────────────────────────

type EmpForm = {
  first_name: string
  middle_name: string
  last_name: string
  company: string
  job: string
  daily_salary: string
  sss_num: string
  pagibig_num: string
  philhealth_num: string
  tin_num: string
  birthday: string
  date_hired: string
}

const EMPTY_FORM: EmpForm = {
  first_name: '', middle_name: '', last_name: '', company: '', job: '',
  daily_salary: '',
  sss_num: '', pagibig_num: '', philhealth_num: '', tin_num: '',
  birthday: '', date_hired: '',
}

const INPUT = 'px-3 py-1.5 text-sm font-sans border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-stone-300 bg-white text-stone-700 w-full'
const LABEL = 'block text-xs font-medium text-stone-500 font-sans mb-1'

function AddEmployeeModal({
  defaultCompany,
  companies,
  jobsByCompany,
  onClose,
  onAdd,
}: {
  defaultCompany: string
  companies: string[]
  jobsByCompany: Record<string, string[]>
  onClose: () => void
  onAdd: (emp: Employee) => void
}) {
  const [form, setForm] = useState<EmpForm>({ ...EMPTY_FORM, company: defaultCompany })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof EmpForm, v: string) => setForm((f) => ({ ...f, [k]: v }))
  const setCompany = (company: string) => setForm((f) => ({ ...f, company, job: '' }))
  const availableJobs = jobsByCompany[form.company] ?? []

  async function handleSubmit() {
    if (!form.first_name.trim() || !form.last_name.trim() || !form.company.trim() || !form.job.trim()
      || !form.sss_num.trim() || !form.philhealth_num.trim() || !form.pagibig_num.trim() || !form.tin_num.trim()) {
      setError('First name, last name, company, job, SSS, PhilHealth, Pag-IBIG, and TIN are required.')
      return
    }
    setSaving(true)
    setError(null)
    const { data: row, error: err } = await supabase.from('employees').insert({
      first_name: form.first_name.trim(),
      middle_name: form.middle_name.trim() || null,
      last_name: form.last_name.trim(),
      company: form.company,
      job: form.job,
      daily_salary: parseFloat(form.daily_salary) || 0,
      nightshift: false,
      is_active: true,
      sss_num: form.sss_num.trim(),
      pagibig_num: form.pagibig_num.trim(),
      philhealth_num: form.philhealth_num.trim(),
      tin_num: form.tin_num.trim(),
      birthday: form.birthday || null,
      date_hired: form.date_hired || null,
    }).select().single()
    setSaving(false)
    if (err || !row) {
      console.error('employees insert failed:', err)
      setError(err?.message ?? 'Failed to add employee.')
      return
    }
    onAdd(row as Employee)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/20 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-white rounded-lg shadow-2xl border border-stone-200 w-full max-w-2xl mx-4 p-6 space-y-4 max-h-[90vh] overflow-y-auto">
        <h2 className="text-[17px] font-medium text-stone-900">Add Employee</h2>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={LABEL}>First Name *</label>
            <input value={form.first_name} onChange={(e) => set('first_name', e.target.value)} className={INPUT} placeholder="First name" />
          </div>
          <div>
            <label className={LABEL}>Middle Name</label>
            <input value={form.middle_name} onChange={(e) => set('middle_name', e.target.value)} className={INPUT} placeholder="Optional" />
          </div>
          <div>
            <label className={LABEL}>Last Name *</label>
            <input value={form.last_name} onChange={(e) => set('last_name', e.target.value)} className={INPUT} placeholder="Last name" />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={LABEL}>Company *</label>
            <select value={form.company} onChange={(e) => setCompany(e.target.value)} className={INPUT}>
              <option value="">Select company…</option>
              {companies.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label className={LABEL}>Job *</label>
            <select value={form.job} onChange={(e) => set('job', e.target.value)} className={INPUT} disabled={!form.company}>
              <option value="">{form.company ? 'Select job…' : 'Select company first'}</option>
              {availableJobs.map((j) => <option key={j} value={j}>{j}</option>)}
            </select>
          </div>
          <div>
            <label className={LABEL}>Daily Salary</label>
            <input type="number" min={0} step="any" value={form.daily_salary} onChange={(e) => set('daily_salary', e.target.value)} className={INPUT} placeholder="0" />
          </div>
        </div>

        <div className="grid grid-cols-4 gap-3">
          <div>
            <label className={LABEL}>SSS No. *</label>
            <input value={form.sss_num} onChange={(e) => set('sss_num', e.target.value)} className={INPUT} placeholder="SSS number" />
          </div>
          <div>
            <label className={LABEL}>PhilHealth No. *</label>
            <input value={form.philhealth_num} onChange={(e) => set('philhealth_num', e.target.value)} className={INPUT} placeholder="PhilHealth number" />
          </div>
          <div>
            <label className={LABEL}>Pag-IBIG No. *</label>
            <input value={form.pagibig_num} onChange={(e) => set('pagibig_num', e.target.value)} className={INPUT} placeholder="Pag-IBIG number" />
          </div>
          <div>
            <label className={LABEL}>TIN *</label>
            <input value={form.tin_num} onChange={(e) => set('tin_num', e.target.value)} className={INPUT} placeholder="TIN number" />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={LABEL}>Birthday</label>
            <input type="date" value={form.birthday} onChange={(e) => set('birthday', e.target.value)} className={INPUT} />
          </div>
          <div>
            <label className={LABEL}>Date Hired</label>
            <input type="date" value={form.date_hired} onChange={(e) => set('date_hired', e.target.value)} className={INPUT} />
          </div>
        </div>

        {error && <p className="text-sm text-red-600 font-sans">{error}</p>}

        <div className="flex justify-end gap-2 pt-2">
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-sm font-medium font-sans rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={saving}
            className="px-5 py-1.5 text-sm font-semibold font-sans rounded-xl bg-at-primary text-white hover:bg-at-primary-hover disabled:opacity-50 transition-colors"
          >
            {saving ? 'Adding…' : 'Add Employee'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Filter dropdown ────────────────────────────────────────────────────────────

function FilterSelect({ label, value, onChange, options }: {
  label: string
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
}) {
  const active = value !== '' && !(label === 'Status' && value === 'active')
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        'h-7 pl-2 pr-6 rounded-md border text-xs font-medium focus:outline-none focus:ring-2 focus:ring-at-primary/30 cursor-pointer',
        active ? 'border-at-primary/40 bg-at-primary/5 text-at-primary' : 'border-stone-200 bg-white text-stone-700',
      )}
    >
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

// ── Deactivate confirmation modal ──────────────────────────────────────────────

function DeactivateConfirmModal({
  name,
  onCancel,
  onConfirm,
  working,
}: {
  name: string
  onCancel: () => void
  onConfirm: () => void
  working: boolean
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/20 backdrop-blur-sm" onClick={onCancel} />
      <div className="relative bg-white rounded-lg shadow-2xl border border-stone-200 w-full max-w-sm mx-4 p-6 space-y-4">
        <h2 className="text-[17px] font-medium text-stone-900">Deactivate {name}?</h2>
        <p className="text-sm text-stone-600 font-sans">
          They won&apos;t appear for new entries on the Daily and Deductions pages. Their past pay stays in the
          weekly summaries, SSS reports and payslips. You can reactivate them anytime.
        </p>
        <div className="flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="px-4 py-1.5 text-sm font-medium font-sans rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-50 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={working}
            className="px-5 py-1.5 text-sm font-semibold font-sans rounded-xl bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
          >
            {working ? 'Deactivating…' : 'Deactivate'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── EmployeesPage ──────────────────────────────────────────────────────────────

type Props = { initialEmployees: Employee[] }

export function EmployeesPage({ initialEmployees }: Props) {
  const gridRef = useRef<AgGridReact<Employee>>(null)
  const timerRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())
  const [saving, setSaving] = useState(false)
  const [showAddModal, setShowAddModal] = useState(false)
  const [employees, setEmployees] = useState<Employee[]>(initialEmployees)
  const [confirmDeactivate, setConfirmDeactivate] = useState<Employee | null>(null)
  const [deactivating, setDeactivating] = useState(false)
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active')
  const [kindFilter, setKindFilter] = useState<Kind | ''>('')
  const [jobFilter, setJobFilter] = useState('')
  const [shiftFilter, setShiftFilter] = useState<'' | 'day' | 'night'>('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [matchCount, setMatchCount] = useState<number | null>(null)

  const { selectedCompany } = useCompany()

  const companies = useMemo(
    () => [...new Set(initialEmployees.map((e) => e.company))].sort(),
    [initialEmployees],
  )

  const jobsByCompany = useMemo(() => {
    const map: Record<string, string[]> = {}
    for (const e of initialEmployees) {
      if (!map[e.company]) map[e.company] = []
      if (!map[e.company].includes(e.job)) map[e.company].push(e.job)
    }
    for (const company in map) map[company].sort()
    return map
  }, [initialEmployees])

  const inCompany = useMemo(() => employees.filter((e) => e.company === selectedCompany), [employees, selectedCompany])
  const inactiveCount = useMemo(() => inCompany.filter((e) => !e.is_active).length, [inCompany])
  const kindsPresent = useMemo(() => new Set(inCompany.map((e) => kindOf(e.job))), [inCompany])
  const jobOptions = useMemo(
    () => [...new Set(inCompany.filter((e) => !kindFilter || kindOf(e.job) === kindFilter).map((e) => e.job))]
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [inCompany, kindFilter],
  )

  const companyEmployees = useMemo(
    () => inCompany.filter((e) =>
      (status === 'all' || (status === 'active') === e.is_active)
      && (!kindFilter || kindOf(e.job) === kindFilter)
      && (!jobFilter || e.job === jobFilter)
      && (!shiftFilter || (shiftFilter === 'night') === e.nightshift)),
    [inCompany, status, kindFilter, jobFilter, shiftFilter],
  )
  const filtersOn = status !== 'active' || !!kindFilter || !!jobFilter || !!shiftFilter
  const clearFilters = () => { setStatus('active'); setKindFilter(''); setJobFilter(''); setShiftFilter('') }

  const handleCellValueChanged = useCallback((params: CellValueChangedEvent<Employee>) => {
    const emp = params.data
    setSaving(true)
    const existing = timerRef.current.get(emp.employee_id)
    if (existing) clearTimeout(existing)
    timerRef.current.set(emp.employee_id, setTimeout(async () => {
      timerRef.current.delete(emp.employee_id)
      await supabase.from('employees').update({
        first_name: emp.first_name,
        middle_name: emp.middle_name || null,
        last_name: emp.last_name,
        company: emp.company,
        job: emp.job,
        daily_salary: emp.daily_salary,
        nightshift: emp.nightshift,
        sss_num: emp.sss_num || null,
        pagibig_num: emp.pagibig_num || null,
        philhealth_num: emp.philhealth_num || null,
        tin_num: emp.tin_num || null,
        birthday: emp.birthday || null,
        date_hired: emp.date_hired || null,
      }).eq('employee_id', emp.employee_id)
      if (timerRef.current.size === 0) setSaving(false)
    }, 500))
  }, [])

  // Employees are never deleted: their pay history must stay in summaries and reports.
  const setActive = useCallback(async (emp: Employee, is_active: boolean) => {
    setActionError(null)
    const { error } = await supabase.from('employees').update({ is_active }).eq('employee_id', emp.employee_id)
    if (error) {
      setActionError(`Couldn't ${is_active ? 'reactivate' : 'deactivate'} ${emp.first_name} ${emp.last_name}: ${error.message}`)
      return false
    }
    setEmployees((prev) => prev.map((e) => e.employee_id === emp.employee_id ? { ...e, is_active } : e))
    return true
  }, [])

  const handleDeactivate = useCallback(async () => {
    if (!confirmDeactivate) return
    setDeactivating(true)
    await setActive(confirmDeactivate, false)
    setDeactivating(false)
    setConfirmDeactivate(null)
  }, [confirmDeactivate, setActive])

  const handleAdd = useCallback((emp: Employee) => {
    setEmployees((prev) => [...prev, emp])
  }, [])

  const ActionCellRenderer = useCallback(({ data }: { data: Employee }) => data.is_active ? (
    <button
      onClick={() => setConfirmDeactivate(data)}
      className="text-xs font-medium font-sans text-stone-400 hover:text-red-600 transition-colors h-full flex items-center"
    >
      Deactivate
    </button>
  ) : (
    <button
      onClick={() => setActive(data, true)}
      className="text-xs font-medium font-sans text-at-primary hover:text-at-primary-hover transition-colors h-full flex items-center"
    >
      Reactivate
    </button>
  ), [setActive])

  const colDefs = useMemo((): ColDef<Employee>[] => [
    {
      field: 'employee_id', headerName: 'ID', width: 70, editable: false,
      cellStyle: { color: '#9297a0', fontVariantNumeric: 'tabular-nums' },
    },
    {
      field: 'last_name', headerName: 'Last Name', editable: true, flex: 1, minWidth: 170,
      cellRenderer: (p: { value?: string; data?: Employee }) => (
        <span className="flex items-center gap-2">
          {p.value}
          {p.data && !p.data.is_active && (
            <span className="inline-flex items-center h-[18px] px-1.5 rounded text-[11px] font-medium bg-stone-100 text-stone-500">Inactive</span>
          )}
        </span>
      ),
    },
    { field: 'first_name', headerName: 'First Name', editable: true, flex: 1, minWidth: 110 },
    { field: 'middle_name', headerName: 'Middle Name', editable: true, flex: 1, minWidth: 130 },
    {
      field: 'job', headerName: 'Job', editable: true, width: 150,
      // Airtable single-select chip
      cellRenderer: (p: { value?: string }) => p.value ? (
        <span className={cn('inline-flex items-center h-[22px] px-2.5 rounded-full text-xs font-medium leading-none', getJobColorConfig(p.value).badge)}>
          {p.value}
        </span>
      ) : null,
    },
    {
      field: 'daily_salary', headerName: 'Salary', editable: true, width: 110,
      cellDataType: 'number',
      valueFormatter: (p) => p.value != null ? `₱${Number(p.value).toFixed(2)}` : '',
    },
    {
      field: 'nightshift', headerName: 'Shift', editable: true, width: 90, cellDataType: false,
      cellEditor: 'agSelectCellEditor', cellEditorParams: { values: [false, true], formatValue: (v: boolean) => v ? 'Night' : 'Day' },
      valueFormatter: (p) => p.value ? 'Night' : 'Day',
      filterValueGetter: (p) => p.data?.nightshift ? 'Night' : 'Day',
    },
    { field: 'date_hired', headerName: 'Date Hired', editable: true, width: 120 },
    { field: 'sss_num', headerName: 'SSS No.', editable: true, width: 130 },
    { field: 'philhealth_num', headerName: 'PhilHealth No.', editable: true, width: 140 },
    { field: 'pagibig_num', headerName: 'Pag-IBIG No.', editable: true, width: 130 },
    { field: 'tin_num', headerName: 'TIN', editable: true, width: 120 },
    { field: 'birthday', headerName: 'Birthday', editable: true, width: 120 },
    {
      headerName: '', width: 100, editable: false, sortable: false, pinned: 'right',
      cellRenderer: ActionCellRenderer,
    },
  ], [ActionCellRenderer])

  const getRowId = useCallback((params: GetRowIdParams<Employee>) => String(params.data.employee_id), [])

  return (
    <div className="h-[calc(100vh-3rem)] bg-canvas flex flex-col">
      <div className="flex-shrink-0 bg-canvas border-b border-stone-200 px-6 py-3 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <h1 className="text-[21px] leading-7 font-medium text-stone-800">Employees</h1>
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400 pointer-events-none" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setSearch('') }}
              placeholder="Search name, job, ID, SSS…"
              aria-label="Search employees"
              className="w-72 pl-8 pr-8 py-1.5 text-sm rounded-md border border-stone-200 bg-white text-stone-800 placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-at-primary/30 focus:border-at-primary [&::-webkit-search-cancel-button]:hidden"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-stone-400 hover:text-stone-700 hover:bg-stone-100"
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </button>
            )}
          </div>
          {search.trim() && matchCount !== null && (
            <span className="text-xs text-stone-500 tabular-nums">
              {matchCount} {matchCount === 1 ? 'match' : 'matches'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {saving && <span className="text-stone-400 text-xs font-mono">saving…</span>}
          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-1.5 px-4 py-1.5 text-sm font-semibold font-sans rounded-xl bg-at-primary text-white hover:bg-at-primary-hover transition-colors"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Add Employee
          </button>
        </div>
      </div>

      <div className="flex-shrink-0 px-6 py-2 border-b border-stone-100 flex items-center gap-2 flex-wrap text-xs">
        <span className="text-stone-500 font-medium mr-1">Filter</span>
        <FilterSelect label="Type" value={kindFilter} onChange={(v) => { setKindFilter(v as Kind | ''); setJobFilter('') }}
          options={[{ value: '', label: 'All types' }, ...KINDS.filter((k) => kindsPresent.has(k.id)).map((k) => ({ value: k.id, label: k.label }))]} />
        <FilterSelect label="Group" value={jobFilter} onChange={setJobFilter}
          options={[{ value: '', label: 'All groups' }, ...jobOptions.map((j) => ({ value: j, label: j }))]} />
        <FilterSelect label="Shift" value={shiftFilter} onChange={(v) => setShiftFilter(v as '' | 'day' | 'night')}
          options={[{ value: '', label: 'Any shift' }, { value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }]} />
        <FilterSelect label="Status" value={status} onChange={(v) => setStatus(v as 'active' | 'inactive' | 'all')}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'inactive', label: `Inactive (${inactiveCount})` },
            { value: 'all', label: 'Active + inactive' },
          ]} />
        {filtersOn && (
          <button onClick={clearFilters} className="px-2 py-1 rounded-md text-at-primary hover:bg-at-primary/10 font-medium">Clear filters</button>
        )}
        <span className="ml-auto text-stone-500 tabular-nums">
          {(search.trim() && matchCount !== null ? matchCount : companyEmployees.length)} of {inCompany.length} employees
        </span>
      </div>

      {actionError && (
        <div className="mx-6 mt-3 px-3 py-2 rounded-md bg-red-50 text-red-700 text-sm flex items-center justify-between">
          <span>{actionError}</span>
          <button onClick={() => setActionError(null)} className="text-red-500 hover:text-red-700 text-xs font-medium">Dismiss</button>
        </div>
      )}

      <div className="flex-1 min-h-0 px-6 py-4">
        <AgGridReact<Employee>
          ref={gridRef}
          theme={airtableGridTheme}
          columnDefs={colDefs}
          rowData={companyEmployees}
          defaultColDef={{ filter: true }}
          rowClassRules={{ 'text-stone-400': (p) => p.data?.is_active === false }}
          quickFilterText={search}
          onModelUpdated={(e) => setMatchCount(e.api.getDisplayedRowCount())}
          rowHeight={GRID_ROW_HEIGHT}
          headerHeight={GRID_HEADER_HEIGHT}
          getRowId={getRowId}
          onCellValueChanged={handleCellValueChanged}
          singleClickEdit
          stopEditingWhenCellsLoseFocus
          suppressMovableColumns
          pagination
          paginationPageSize={20}
        />
      </div>

      {showAddModal && (
        <AddEmployeeModal
          defaultCompany={selectedCompany}
          companies={companies}
          jobsByCompany={jobsByCompany}
          onClose={() => setShowAddModal(false)}
          onAdd={handleAdd}
        />
      )}

      {confirmDeactivate && (
        <DeactivateConfirmModal
          name={`${confirmDeactivate.first_name} ${confirmDeactivate.last_name}`}
          onCancel={() => setConfirmDeactivate(null)}
          onConfirm={handleDeactivate}
          working={deactivating}
        />
      )}
    </div>
  )
}
