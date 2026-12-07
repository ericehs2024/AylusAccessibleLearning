import React, { useState, useEffect } from 'react'
import api from '../api'
import PasswordInput from '../components/PasswordInput'
import { useAdmin } from '../context/AdminContext'
import { trackEvent } from '../utils/analytics'

function toDayMap(rows) {
  const m = {}
  for (const r of rows || []) m[r.day] = r.count
  return m
}

function fmtDate(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function daysDescending(from, to) {
  const out = []
  if (!from || !to) return out
  const d = new Date(`${to}T00:00:00`)
  const start = new Date(`${from}T00:00:00`)
  let guard = 0
  while (d >= start && guard++ < 400) {
    out.push(fmtDate(d))
    d.setDate(d.getDate() - 1)
  }
  return out
}

function AnalyticsSummary({ data, from, to }) {
  const pvMap = toDayMap(data.dailyPageviews)
  const pwMap = toDayMap(data.dailyPasswordChanges)
  const adMap = toDayMap(data.dailyAdminLogins)
  const totalPv = (data.dailyPageviews || []).reduce((s, r) => s + r.count, 0)
  const totalPw = (data.dailyPasswordChanges || []).reduce((s, r) => s + r.count, 0)
  const totalAd = (data.dailyAdminLogins || []).reduce((s, r) => s + r.count, 0)
  const dayList = daysDescending(from, to)
  const branchByDay = {}
  for (const r of data.dailyBranchPageviews || []) {
    (branchByDay[r.day] = branchByDay[r.day] || []).push(r)
  }
  const card = { border: '1px solid #000', borderRadius: 4, padding: '10px 12px', textAlign: 'center', flex: '1 1 140px', background: '#fff' }
  const cardLabel = { fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.6, color: '#555' }
  const th = { padding: '8px 6px', textAlign: 'left', borderBottom: '3px solid #000' }
  const td = { padding: '8px 6px', borderBottom: '1px solid #000' }
  const linkStyle = { color: '#0b57d0', textDecoration: 'underline' }
  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={card}>
          <div style={cardLabel}>Pageviews</div>
          <div style={{ fontSize: 24, fontWeight: 800 }}>{totalPv}</div>
        </div>
        <div style={card}>
          <div style={cardLabel}>Password changes</div>
          <div style={{ fontSize: 24, fontWeight: 800 }}>{totalPw}</div>
        </div>
        <div style={card}>
          <div style={cardLabel}>Admin logins</div>
          <div style={{ fontSize: 24, fontWeight: 800 }}>{totalAd}</div>
        </div>
      </div>

      <h4 style={{ fontSize: 13, margin: '0 0 8px' }}>Daily activity ({from} → {to})</h4>
      <div style={{ overflowX: 'auto', overflowY: 'auto', maxHeight: 420, marginBottom: 16 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr>
              <th style={th}>Day</th>
              <th style={th}>Branches (pageviews)</th>
              <th style={{ ...th, textAlign: 'right' }}>Pageviews</th>
              <th style={{ ...th, textAlign: 'right' }}>Pw changes</th>
              <th style={{ ...th, textAlign: 'right' }}>Admin logins</th>
            </tr>
          </thead>
          <tbody>
            {dayList.map(day => {
              const branches = branchByDay[day] || []
              return (
                <tr key={day}>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>{day}</td>
                  <td style={td}>
                    {branches.length === 0 ? <span style={{ color: '#777' }}>—</span> : branches.map((b, i) => (
                      <span key={b.branchId}>
                        {i > 0 ? ', ' : ''}
                        <a href={`/branch/${b.branchId}`} title={`${window.location.origin}/branch/${b.branchId}`} target="_blank" rel="noopener noreferrer" style={linkStyle}>{b.branchName}</a>
                        <span style={{ color: '#555' }}> ({b.count})</span>
                      </span>
                    ))}
                  </td>
                  <td style={{ ...td, textAlign: 'right' }}>{pvMap[day] || 0}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{pwMap[day] || 0}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{adMap[day] || 0}</td>
                </tr>
              )
            })}
            {dayList.length === 0 && (
              <tr><td style={td} colSpan={5}>Select a date range to see daily activity.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
        <div>
          <h4 style={{ fontSize: 13, margin: '0 0 8px' }}>Branch visits ({from} → {to})</h4>
          {(data.branchVisits || []).length === 0 && <div style={{ fontSize: 12, color: '#555' }}>No branch page visits in this range.</div>}
          {(data.branchVisits || []).length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={th}>Branch</th>
                    <th style={th}>Branch URL</th>
                    <th style={{ ...th, textAlign: 'right' }}>Pageviews</th>
                    <th style={th}>Last visit</th>
                  </tr>
                </thead>
                <tbody>
                  {data.branchVisits.map(b => (
                    <tr key={b.branchId}>
                      <td style={td}>{b.branchName}</td>
                      <td style={{ ...td, wordBreak: 'break-all' }}>
                        <a href={b.branchUrl} target="_blank" rel="noopener noreferrer" style={linkStyle}>{`${window.location.origin}${b.branchUrl}`}</a>
                      </td>
                      <td style={{ ...td, textAlign: 'right' }}>{b.pageviews}</td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>{b.lastVisit ? new Date(b.lastVisit).toLocaleString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div>
          <h4 style={{ fontSize: 13, margin: '0 0 8px' }}>Most used pages ({from} → {to})</h4>
          {(data.topPages || []).length === 0 && <div style={{ fontSize: 12, color: '#555' }}>No pageviews yet.</div>}
          {(data.topPages || []).length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr>
                  <th style={th}>Page</th>
                  <th style={{ ...th, textAlign: 'right' }}>Views</th>
                </tr>
              </thead>
              <tbody>
                {data.topPages.map(p => (
                  <tr key={p.path}>
                    <td style={{ ...td, wordBreak: 'break-all' }}>{p.path}</td>
                    <td style={{ ...td, textAlign: 'right' }}>{p.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}

export default function Admin(){
  const { adminToken, adminLogin, adminLogout, isAdminAuthed } = useAdmin()
  const [adminUsername, setAdminUsername] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [branches, setBranches] = useState([])
  const [branchLoading, setBranchLoading] = useState(false)
  const [listErr, setListErr] = useState('')

  // new branch form
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [branchPassword, setBranchPassword] = useState('')
  const [createErr, setCreateErr] = useState('')
  const [createOk, setCreateOk] = useState('')
  const [creating, setCreating] = useState(false)

  // site analytics (date range)
  const [analyticsFrom, setAnalyticsFrom] = useState(() => fmtDate(new Date(Date.now() - 29 * 86400000)))
  const [analyticsTo, setAnalyticsTo] = useState(() => fmtDate(new Date()))
  const [analytics, setAnalytics] = useState(null)
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsErr, setAnalyticsErr] = useState('')

  // issue reports + contact messages + error logs
  const [reports, setReports] = useState([])
  const [reportsLoading, setReportsLoading] = useState(false)
  const [reportsErr, setReportsErr] = useState('')
  const [contacts, setContacts] = useState([])
  const [contactsLoading, setContactsLoading] = useState(false)
  const [contactsErr, setContactsErr] = useState('')
  const [feedback, setFeedback] = useState([])
  const [feedbackLoading, setFeedbackLoading] = useState(false)
  const [feedbackErr, setFeedbackErr] = useState('')
  const [logs, setLogs] = useState([])
  const [logsLoading, setLogsLoading] = useState(false)
  const [logsErr, setLogsErr] = useState('')
  const [logCategory, setLogCategory] = useState('all')
  const [logQuery, setLogQuery] = useState('')

  // search existing branches
  const [branchQuery, setBranchQuery] = useState('')

  const isAuthed = isAdminAuthed

  const fetchBranches = async () => {
    if(!adminToken) return
    setBranchLoading(true)
    setListErr('')
    try{
      // api.js interceptor will attach correct admin token (aylus_admin_token), never branch token
      const res = await api.get('/api/admin/branches')
      setBranches(res.data)
    }catch(e){
      const msg = e.response?.data?.error || 'Failed to load branches'
      setListErr(msg)
      if(e.response?.status === 401 || e.response?.status === 403){
        // admin token invalid/expired -> force re-login, but do NOT touch branch session
        adminLogout()
      }
    }finally{ setBranchLoading(false)}
  }

  useEffect(()=>{
    if(adminToken) fetchBranches()
  }, [adminToken])

  const fetchAnalytics = async (from, to) => {
    setAnalyticsLoading(true)
    setAnalyticsErr('')
    try{
      const params = new URLSearchParams({ from, to })
      const res = await api.get(`/api/admin/analytics?${params.toString()}`)
      setAnalytics(res.data)
    }catch(e){
      setAnalyticsErr(e.response?.data?.error || 'Failed to load analytics')
      console.error('[Admin] GET /api/admin/analytics failed', e.response?.data || e.message)
    }finally{ setAnalyticsLoading(false)}
  }

  useEffect(()=>{
    if(adminToken) fetchAnalytics(analyticsFrom, analyticsTo)
  }, [adminToken])

  const changeAnalyticsFrom = (value) => {
    if (!value) return
    const to = value > analyticsTo ? value : analyticsTo
    setAnalyticsFrom(value)
    if (to !== analyticsTo) setAnalyticsTo(to)
    fetchAnalytics(value, to)
  }

  const changeAnalyticsTo = (value) => {
    if (!value) return
    const from = value < analyticsFrom ? value : analyticsFrom
    setAnalyticsTo(value)
    if (from !== analyticsFrom) setAnalyticsFrom(from)
    fetchAnalytics(from, value)
  }

  const applyAnalyticsPreset = (days) => {
    const to = fmtDate(new Date())
    const from = fmtDate(new Date(Date.now() - (days - 1) * 86400000))
    setAnalyticsFrom(from)
    setAnalyticsTo(to)
    fetchAnalytics(from, to)
  }

  const fetchReports = async () => {
    if(!adminToken) return
    setReportsLoading(true); setReportsErr('')
    try{
      const res = await api.get('/api/admin/reports?limit=50')
      setReports(res.data)
    }catch(e){
      setReportsErr(e.response?.data?.error || 'Failed to load reports')
      console.error('[Admin] GET /api/admin/reports failed', e.response?.data || e.message)
    }finally{ setReportsLoading(false)}
  }

  const fetchContacts = async () => {
    if(!adminToken) return
    setContactsLoading(true); setContactsErr('')
    try{
      const res = await api.get('/api/admin/contact?limit=50')
      setContacts(res.data)
    }catch(e){
      setContactsErr(e.response?.data?.error || 'Failed to load contact messages')
      console.error('[Admin] GET /api/admin/contact failed', e.response?.data || e.message)
    }finally{ setContactsLoading(false)}
  }

  const fetchFeedback = async () => {
    if(!adminToken) return
    setFeedbackLoading(true); setFeedbackErr('')
    try{
      const res = await api.get('/api/admin/feedback?limit=100')
      setFeedback(res.data)
    }catch(e){
      setFeedbackErr(e.response?.data?.error || 'Failed to load feedback')
      console.error('[Admin] GET /api/admin/feedback failed', e.response?.data || e.message)
    }finally{ setFeedbackLoading(false)}
  }

  const fetchLogs = async (overrides = {}) => {
    if(!adminToken) return
    const category = overrides.category ?? logCategory
    const q = overrides.q ?? logQuery
    setLogsLoading(true); setLogsErr('')
    try{
      const params = new URLSearchParams({ limit: '100', level: 'error' })
      if(category && category !== 'all') params.set('category', category)
      if(q && q.trim()) params.set('q', q.trim())
      const res = await api.get(`/api/admin/logs?${params.toString()}`)
      setLogs(res.data)
    }catch(e){
      setLogsErr(e.response?.data?.error || 'Failed to load logs')
      console.error('[Admin] GET /api/admin/logs failed', e.response?.data || e.message)
    }finally{ setLogsLoading(false)}
  }

  useEffect(()=>{
    if(adminToken){ fetchReports(); fetchContacts(); fetchFeedback(); fetchLogs({ category: 'all', q: '' }) }
  }, [adminToken])

  const handleLogin = async (e)=>{
    e.preventDefault()
    setErr(''); setLoading(true)
    if(!adminUsername.trim() || !password){
      setErr('Username and password required')
      setLoading(false)
      return
    }
    try{
      const res = await api.post('/api/admin/login', { username: adminUsername.trim(), password })
      const t = res.data.token
      adminLogin(t)
      trackEvent('admin_login')
      setPassword('')
    }catch(ex){
      setErr(ex.response?.data?.error || 'Invalid credentials')
    }finally{ setLoading(false)}
  }

  const handleLogout = ()=>{
    adminLogout()
    setBranches([])
  }

  const toggleFeatured = async (b)=>{
    try{
      const res = await api.put(`/api/admin/branches/${b.id}/featured`, { featured: !b.featured })
      setBranches(prev => prev.map(x => x.id === b.id ? { ...x, featured: res.data.featured } : x))
    }catch(ex){
      console.error(`[Admin] PUT /api/admin/branches/${b.id}/featured failed`, ex.response?.data || ex.message)
      setListErr(ex.response?.data?.error || 'Failed to update featured flag')
    }
  }

  const handleCreate = async (e)=>{
    e.preventDefault()
    setCreateErr(''); setCreateOk('')
    if(!name.trim() || !username.trim() || !branchPassword){
      setCreateErr('Name, username and password are required')
      return
    }
    setCreating(true)
    try{
      // interceptor attaches admin token automatically
      const res = await api.post('/api/admin/branches', {
        name: name.trim(),
        username: username.trim(),
        password: branchPassword
      })
      setCreateOk(`Branch "${res.data.name}" created (username: ${res.data.username})`)
      setName(''); setUsername(''); setBranchPassword('')
      fetchBranches()
    }catch(ex){
      setCreateErr(ex.response?.data?.error || 'Failed to create branch')
    }finally{ setCreating(false)}
  }

  // --- Login gate (username + password) ---
  if(!isAuthed){
    return (
      <div className="container" style={{maxWidth:460, padding:'60px 20px'}}>
        <h2 style={{marginBottom:8}}>Admin</h2>
        <p style={{color:'#5f6368', fontSize:13, marginBottom:18}}>Enter admin username and password to access control panel. Distinct from branch logins.</p>
        <form onSubmit={handleLogin} className="card">
          {err && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, borderRadius:4, marginBottom:12, fontSize:14, border:'2px solid #000'}}>{err}</div>}
          <label className="label">Username</label>
          <input className="input" value={adminUsername} onChange={e=>setAdminUsername(e.target.value)} placeholder="admin" autoFocus style={{borderWidth:3, borderColor:'#000'}} />
          <label className="label" style={{marginTop:12, display:'block'}}>Password</label>
          <PasswordInput value={password} onChange={e=>setPassword(e.target.value)} placeholder="••••••••" style={{borderWidth:3, borderColor:'#000'}} />
          <button className="btn" style={{marginTop:16, width:'100%', justifyContent:'center', border:'3px solid #000'}} disabled={loading}>{loading ? 'Verifying...' : 'Enter'}</button>
        </form>
      </div>
    )
  }

  // --- Admin control panel ---
  return (
    <div className="container" style={{maxWidth:860, padding:'24px 20px 40px'}}>
      <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', gap:12, flexWrap:'wrap', marginBottom:16}}>
        <h2 style={{borderLeft:'4px solid #000', paddingLeft:10}}>Admin Control Panel</h2>
        <button className="btn btn-outline" onClick={handleLogout} style={{borderWidth:3, borderColor:'#000', color:'#000'}}>Log out</button>
      </div>

      <div className="wire-card" style={{marginBottom:20}}>
        <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, marginBottom:6}}>Add New Branch</h3>
        <p style={{fontSize:12, color:'#333', marginBottom:14}}>Create a branch with a display name, login username and password. Branches appear under “All branches”.</p>
        <form onSubmit={handleCreate}>
          {createErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, borderRadius:0, marginBottom:12, fontSize:13, border:'3px solid #000'}}>{createErr}</div>}
          {createOk && <div style={{background:'#e6f4ea', color:'#137333', padding:10, borderRadius:0, marginBottom:12, fontSize:13, border:'3px solid #000'}}>{createOk}</div>}
          <label className="label">Branch Name</label>
          <input className="input" value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Aylus - Great Neck" style={{borderWidth:3, borderColor:'#000'}} />
          <label className="label" style={{marginTop:12, display:'block'}}>Username (login)</label>
          <input className="input" value={username} onChange={e=>setUsername(e.target.value)} placeholder="e.g. greatneck" style={{borderWidth:3, borderColor:'#000'}} />
          <label className="label" style={{marginTop:12, display:'block'}}>Password</label>
          <PasswordInput value={branchPassword} onChange={e=>setBranchPassword(e.target.value)} placeholder="••••••••" style={{borderWidth:3, borderColor:'#000'}} />
          <button className="btn" style={{marginTop:16, border:'3px solid #000'}} disabled={creating}>{creating ? 'Creating...' : 'Add Branch'}</button>
        </form>
      </div>

      <div className="wire-card" style={{marginBottom:20}}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap', marginBottom:6}}>
          <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, margin:0}}>Site Analytics</h3>
          <div style={{display:'flex', gap:8, alignItems:'flex-end', flexWrap:'wrap'}}>
            <div>
              <label className="label" htmlFor="analytics-from" style={{margin:0}}>From</label>
              <input
                id="analytics-from"
                type="date"
                className="input"
                value={analyticsFrom}
                max={analyticsTo}
                onChange={e=>changeAnalyticsFrom(e.target.value)}
                style={{marginTop:0, width:'auto', padding:'6px 8px'}}
              />
            </div>
            <div>
              <label className="label" htmlFor="analytics-to" style={{margin:0}}>To</label>
              <input
                id="analytics-to"
                type="date"
                className="input"
                value={analyticsTo}
                min={analyticsFrom}
                onChange={e=>changeAnalyticsTo(e.target.value)}
                style={{marginTop:0, width:'auto', padding:'6px 8px'}}
              />
            </div>
            <div style={{display:'flex', gap:4}}>
              <button type="button" className="btn btn-small btn-outline" onClick={()=>applyAnalyticsPreset(7)}>7d</button>
              <button type="button" className="btn btn-small btn-outline" onClick={()=>applyAnalyticsPreset(30)}>30d</button>
              <button type="button" className="btn btn-small btn-outline" onClick={()=>applyAnalyticsPreset(90)}>90d</button>
            </div>
          </div>
        </div>
        <p style={{fontSize:12, color:'#333', marginBottom:14}}>Daily pageviews, branch page visits with URLs, branch password changes, admin logins, and most used pages, scoped to the selected date range. Session replays and heatmaps live in the Microsoft Clarity dashboard.</p>
        {analyticsLoading && <div style={{fontSize:13, color:'#555'}}>Loading analytics...</div>}
        {analyticsErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, fontSize:13, border:'3px solid #000', marginBottom:10}}>{analyticsErr}</div>}
        {analytics && !analyticsLoading && (
          <AnalyticsSummary data={analytics} from={analytics.from || analyticsFrom} to={analytics.to || analyticsTo} />
        )}
      </div>

      <div className="wire-card" style={{marginBottom:20}}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap', marginBottom:6}}>
          <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, margin:0}}>Issue Reports ({reports.length})</h3>
          <button type="button" className="btn btn-small btn-outline" onClick={fetchReports}>Refresh</button>
        </div>
        <p style={{fontSize:12, color:'#333', marginBottom:14}}>Issues submitted from the Hour Compiler "Report Issue" form (newest first, up to 50).</p>
        {reportsLoading && <div style={{fontSize:13, color:'#555'}}>Loading reports...</div>}
        {reportsErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, fontSize:13, border:'3px solid #000', marginBottom:10}}>{reportsErr}</div>}
        {!reportsLoading && !reportsErr && reports.length === 0 && <div style={{fontSize:13, color:'#555'}}>No issue reports yet.</div>}
        {!reportsLoading && reports.length > 0 && (
          <div style={{overflowX:'auto'}}>
            <table style={{width:'100%', borderCollapse:'collapse', fontSize:12}}>
              <thead>
                <tr style={{textAlign:'left', borderBottom:'3px solid #000'}}>
                  <th style={{padding:'8px 6px'}}>When</th>
                  <th style={{padding:'8px 6px'}}>Email</th>
                  <th style={{padding:'8px 6px'}}>Branch URL</th>
                  <th style={{padding:'8px 6px'}}>Issue</th>
                </tr>
              </thead>
              <tbody>
                {reports.map(r => (
                  <tr key={r.id} style={{borderBottom:'1px solid #000', verticalAlign:'top'}}>
                    <td style={{padding:'8px 6px', whiteSpace:'nowrap'}}>{r.createdAt ? new Date(r.createdAt).toLocaleString() : '—'}</td>
                    <td style={{padding:'8px 6px', wordBreak:'break-all', maxWidth:200}}>{r.email || '—'}</td>
                    <td style={{padding:'8px 6px', wordBreak:'break-all', maxWidth:260}}>{r.branchUrl}</td>
                    <td style={{padding:'8px 6px', whiteSpace:'pre-wrap'}}>{r.issue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="wire-card" style={{marginBottom:20}}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap', marginBottom:6}}>
          <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, margin:0}}>Hour Compiler Feedback ({feedback.length})</h3>
          <button type="button" className="btn btn-small btn-outline" onClick={fetchFeedback}>Refresh</button>
        </div>
        <p style={{fontSize:12, color:'#333', marginBottom:14}}>
          Submitted when visitors click the Hour Compiler thumbs-up button (newest first, up to 100).
          {' '}Entries shown: <strong>{feedback.length}</strong>, hours saved in these entries: <strong>{Math.round(feedback.reduce((s, f) => s + (Number(f.hoursSaved) || 0), 0) * 100) / 100}</strong>.
        </p>
        {feedbackLoading && <div style={{fontSize:13, color:'#555'}}>Loading feedback...</div>}
        {feedbackErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, fontSize:13, border:'3px solid #000', marginBottom:10}}>{feedbackErr}</div>}
        {!feedbackLoading && !feedbackErr && feedback.length === 0 && <div style={{fontSize:13, color:'#555'}}>No feedback yet.</div>}
        {!feedbackLoading && feedback.length > 0 && (
          <div style={{overflowX:'auto'}}>
            <table style={{width:'100%', borderCollapse:'collapse', fontSize:12}}>
              <thead>
                <tr style={{textAlign:'left', borderBottom:'3px solid #000'}}>
                  <th style={{padding:'8px 6px'}}>When</th>
                  <th style={{padding:'8px 6px', textAlign:'right'}}>Hours saved</th>
                  <th style={{padding:'8px 6px'}}>Review</th>
                </tr>
              </thead>
              <tbody>
                {feedback.map(f => (
                  <tr key={f.id} style={{borderBottom:'1px solid #000', verticalAlign:'top'}}>
                    <td style={{padding:'8px 6px', whiteSpace:'nowrap'}}>{f.createdAt ? new Date(f.createdAt).toLocaleString() : '—'}</td>
                    <td style={{padding:'8px 6px', textAlign:'right', fontWeight:700}}>{f.hoursSaved != null ? f.hoursSaved : '—'}</td>
                    <td style={{padding:'8px 6px', whiteSpace:'pre-wrap'}}>{f.review || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="wire-card" style={{marginBottom:20}}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap', marginBottom:6}}>
          <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, margin:0}}>Contact Messages ({contacts.length})</h3>
          <button type="button" className="btn btn-small btn-outline" onClick={fetchContacts}>Refresh</button>
        </div>
        <p style={{fontSize:12, color:'#333', marginBottom:14}}>Messages submitted from the public "Contact us" page (newest first, up to 50).</p>
        {contactsLoading && <div style={{fontSize:13, color:'#555'}}>Loading messages...</div>}
        {contactsErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, fontSize:13, border:'3px solid #000', marginBottom:10}}>{contactsErr}</div>}
        {!contactsLoading && !contactsErr && contacts.length === 0 && <div style={{fontSize:13, color:'#555'}}>No contact messages yet.</div>}
        {!contactsLoading && contacts.length > 0 && (
          <div style={{overflowX:'auto'}}>
            <table style={{width:'100%', borderCollapse:'collapse', fontSize:12}}>
              <thead>
                <tr style={{textAlign:'left', borderBottom:'3px solid #000'}}>
                  <th style={{padding:'8px 6px'}}>When</th>
                  <th style={{padding:'8px 6px'}}>Email</th>
                  <th style={{padding:'8px 6px'}}>Branch URL</th>
                  <th style={{padding:'8px 6px'}}>Notes</th>
                </tr>
              </thead>
              <tbody>
                {contacts.map(c => (
                  <tr key={c.id} style={{borderBottom:'1px solid #000', verticalAlign:'top'}}>
                    <td style={{padding:'8px 6px', whiteSpace:'nowrap'}}>{c.createdAt ? new Date(c.createdAt).toLocaleString() : '—'}</td>
                    <td style={{padding:'8px 6px', wordBreak:'break-all'}}><a href={`mailto:${c.email}`}>{c.email}</a></td>
                    <td style={{padding:'8px 6px', wordBreak:'break-all', maxWidth:260}}>{c.branchUrl || '—'}</td>
                    <td style={{padding:'8px 6px', whiteSpace:'pre-wrap'}}>{c.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="wire-card" style={{marginBottom:20}}>
        <div style={{display:'flex', justifyContent:'space-between', alignItems:'center', gap:10, flexWrap:'wrap', marginBottom:6}}>
          <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, margin:0}}>Error Logs</h3>
          <button type="button" className="btn btn-small btn-outline" onClick={() => fetchLogs()}>Refresh</button>
        </div>
        <p style={{fontSize:12, color:'#333', marginBottom:10}}>Errors only: 4xx/5xx responses, timeouts/aborts, and Gemini/Hour Compiler failures (newest first, up to 100).</p>
        <div style={{display:'flex', gap:8, flexWrap:'wrap', alignItems:'flex-end', marginBottom:12}}>
          <div>
            <label className="label" htmlFor="log-category" style={{margin:0}}>Category</label>
            <select id="log-category" className="select" value={logCategory} onChange={e => { setLogCategory(e.target.value); fetchLogs({ category: e.target.value }) }} style={{marginTop:0, width:'auto', padding:'6px 8px'}}>
              <option value="all">All</option>
              <option value="http">http</option>
              <option value="hour-compiler">hour-compiler</option>
              <option value="report">report</option>
              <option value="contact">contact</option>
              <option value="feedback">feedback</option>
              <option value="general">general</option>
            </select>
          </div>
          <div style={{flex:'1 1 220px', maxWidth:340}}>
            <label className="label" htmlFor="log-query" style={{margin:0}}>Search</label>
            <input id="log-query" className="input" placeholder="message, path, meta..." value={logQuery} onChange={e => setLogQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); fetchLogs() } }} style={{marginTop:0}} />
          </div>
          <button type="button" className="btn btn-small btn-outline" onClick={() => fetchLogs()}>Search</button>
        </div>
        {logsLoading && <div style={{fontSize:13, color:'#555'}}>Loading logs...</div>}
        {logsErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, fontSize:13, border:'3px solid #000', marginBottom:10}}>{logsErr}</div>}
        {!logsLoading && !logsErr && logs.length === 0 && <div style={{fontSize:13, color:'#555'}}>No error logs yet.</div>}
        {!logsLoading && logs.length > 0 && (
          <div style={{overflowX:'auto'}}>
            <table style={{width:'100%', borderCollapse:'collapse', fontSize:12}}>
              <thead>
                <tr style={{textAlign:'left', borderBottom:'3px solid #000'}}>
                  <th style={{padding:'8px 6px'}}>When</th>
                  <th style={{padding:'8px 6px'}}>Category</th>
                  <th style={{padding:'8px 6px'}}>Message</th>
                  <th style={{padding:'8px 6px'}}>Detail</th>
                </tr>
              </thead>
              <tbody>
                {logs.map(l => (
                  <tr key={l.id} style={{borderBottom:'1px solid #000', verticalAlign:'top'}}>
                    <td style={{padding:'8px 6px', whiteSpace:'nowrap'}}>{l.createdAt ? new Date(l.createdAt).toLocaleString() : '—'}</td>
                    <td style={{padding:'8px 6px'}}>{l.category}</td>
                    <td style={{padding:'8px 6px', wordBreak:'break-word'}}>{l.message}</td>
                    <td style={{padding:'8px 6px', maxWidth:320, wordBreak:'break-all', color:'#555'}}>
                      {l.method ? `${l.method} ` : ''}{l.path || ''}{l.status ? ` → ${l.status}` : ''}{l.durationMs != null ? ` (${l.durationMs}ms)` : ''}
                      {l.meta ? <div style={{marginTop:4}}>{JSON.stringify(l.meta)}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="wire-card">
        <h3 style={{fontFamily:'Arial, Helvetica, sans-serif', fontSize:14, fontWeight:800, marginBottom:10}}>Existing Branches ({branches.length})</h3>
        <div style={{display:'flex', gap:8, marginBottom:12, flexWrap:'wrap', alignItems:'center'}}>
          <input
            className="input"
            placeholder="Search branches (name, username, email)..."
            value={branchQuery}
            onChange={e=>setBranchQuery(e.target.value)}
            style={{marginTop:0, flex:'1 1 220px', maxWidth:340}}
            aria-label="Search existing branches"
          />
          {branchQuery && <button type="button" className="btn btn-small btn-outline" onClick={()=>setBranchQuery('')}>Clear</button>}
        </div>
        {branchLoading && <div style={{fontSize:13, color:'#555'}}>Loading branches...</div>}
        {listErr && <div style={{background:'#fce8e6', color:'#b3261e', padding:10, fontSize:13, border:'3px solid #000', marginBottom:10}}>{listErr}</div>}
        {!branchLoading && !listErr && branches.length === 0 && <div style={{fontSize:13, color:'#555'}}>No branches yet.</div>}
        {!branchLoading && !listErr && branches.length > 0 && (() => {
          const q = branchQuery.trim().toLowerCase()
          const filtered = q
            ? branches.filter(b => [b.name, b.username, b.email, b.id].filter(Boolean).some(v => String(v).toLowerCase().includes(q)))
            : branches
          if (filtered.length === 0) return <div style={{fontSize:13, color:'#555'}}>No branches match “{branchQuery.trim()}”.</div>
          return (
          <>
          {q && <p style={{fontSize:12, color:'#555', marginBottom:8}}>Showing {filtered.length} of {branches.length} branch(es) for “{branchQuery.trim()}”.</p>}
          <div style={{overflowX:'auto'}}>
            <table style={{width:'100%', borderCollapse:'collapse', fontSize:13}}>
              <thead>
                <tr style={{textAlign:'left', borderBottom:'3px solid #000'}}>
                  <th style={{padding:'8px 6px'}}>Branch Name</th>
                  <th style={{padding:'8px 6px'}}>Username</th>
                  <th style={{padding:'8px 6px'}}>Email</th>
                  <th style={{padding:'8px 6px'}}>Featured</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(b=> (
                  <tr key={b.id} style={{borderBottom:'1px solid #000'}}>
                    <td style={{padding:'8px 6px', fontWeight:700}}>{b.name}</td>
                    <td style={{padding:'8px 6px'}}>{b.username}</td>
                    <td style={{padding:'8px 6px'}}>{b.email || '—'}</td>
                    <td style={{padding:'8px 6px'}}>
                      <label style={{display:'inline-flex', alignItems:'center', gap:6, cursor:'pointer', fontSize:12}}>
                        <input type="checkbox" checked={!!b.featured} onChange={()=>toggleFeatured(b)} aria-label={`Featured: ${b.name}`} />
                        {b.featured ? 'Yes' : 'No'}
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
          )
        })()}
      </div>
    </div>
  )
}
