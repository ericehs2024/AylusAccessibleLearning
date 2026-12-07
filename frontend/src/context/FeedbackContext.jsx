import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import api from '../api'

const FeedbackContext = createContext(null)
export const useFeedback = () => useContext(FeedbackContext)

const SESSION_RATED_KEY = 'aylus_feedback_rated_session'

function formatHours(v) {
  const n = Number(v) || 0
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 })
}

export function FeedbackProvider({ children }) {
  const [stats, setStats] = useState({ likes: 0, hoursSaved: 0 })
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [rated, setRated] = useState(() => {
    try { return sessionStorage.getItem(SESSION_RATED_KEY) === '1' } catch { return false }
  })
  const [hours, setHours] = useState('')
  const [review, setReview] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const location = useLocation()
  const autoShownRef = useRef(false)
  const interactedRef = useRef(false)
  const closeTimerRef = useRef(null)
  const prevPathRef = useRef(location.pathname)

  const refreshStats = useCallback(async () => {
    try {
      const res = await api.get('/api/feedback/stats')
      setStats({
        likes: Number(res.data?.likes) || 0,
        hoursSaved: Number(res.data?.hoursSaved) || 0,
      })
    } catch (e) {
      console.error('[Feedback] failed to load stats', e.response?.data || e.message)
    }
  }, [])

  useEffect(() => { refreshStats() }, [refreshStats])

  useEffect(() => () => { if (closeTimerRef.current) clearTimeout(closeTimerRef.current) }, [])

  const openPrompt = useCallback(() => {
    interactedRef.current = true
    if (closeTimerRef.current) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null }
    setError('')
    setMessage('')
    setOpen(true)
    refreshStats()
  }, [refreshStats])

  const closePrompt = useCallback(() => {
    if (submitting) return
    setOpen(false)
    setError('')
    setMessage('')
  }, [submitting])

  // Called after a successful compile that returned results.
  const markPending = useCallback(() => { setPending(true) }, [])

  // If they ran the compiler successfully but never rated, prompt when they leave the tab/page.
  useEffect(() => {
    const maybePrompt = () => {
      if (!pending || rated) return
      if (autoShownRef.current || interactedRef.current) return
      autoShownRef.current = true
      setOpen(true)
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') maybePrompt() }
    window.addEventListener('pagehide', maybePrompt)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', maybePrompt)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [pending, rated])

  // If they navigate away from the Hour Compiler without rating, prompt them.
  useEffect(() => {
    const prev = prevPathRef.current
    prevPathRef.current = location.pathname
    const isCompilerPath = (p) => p === '/platform' || p === '/hour-compiler'
      || p.startsWith('/platform/') || p.startsWith('/hour-compiler/')
    if (!isCompilerPath(prev) || isCompilerPath(location.pathname)) return
    if (!pending || rated || autoShownRef.current || interactedRef.current) return
    autoShownRef.current = true
    setOpen(true)
  }, [location.pathname, pending, rated])

  // Escape closes the overlay; lock body scroll while it is open.
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') closePrompt() }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, closePrompt])

  const submit = useCallback(async (e) => {
    e?.preventDefault?.()
    if (submitting) return
    setError('')
    setMessage('')
    const rawHours = String(hours || '').trim()
    let hoursNum = null
    if (rawHours !== '') {
      hoursNum = Number(rawHours)
      if (!Number.isFinite(hoursNum) || hoursNum < 0 || hoursNum > 100000) {
        setError('Please enter a valid number of hours saved.')
        return
      }
      hoursNum = Math.round(hoursNum * 100) / 100
    }
    setSubmitting(true)
    try {
      const res = await api.post('/api/feedback', {
        hoursSaved: hoursNum,
        review: review.trim() || undefined,
        page: '/hour-compiler',
      })
      setStats(prev => ({
        likes: prev.likes + 1,
        hoursSaved: Math.round((prev.hoursSaved + (hoursNum || 0)) * 100) / 100,
      }))
      setRated(true)
      setPending(false)
      try { sessionStorage.setItem(SESSION_RATED_KEY, '1') } catch { /* ignore */ }
      setHours('')
      setReview('')
      setMessage(res.data?.message || 'Thank you for your feedback!')
      refreshStats()
      closeTimerRef.current = setTimeout(() => {
        setOpen(false)
        setMessage('')
        closeTimerRef.current = null
      }, 1600)
    } catch (ex) {
      setError(ex.response?.data?.error || 'Failed to submit feedback. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }, [hours, review, submitting, refreshStats])

  const value = {
    stats,
    likes: stats.likes,
    hoursSaved: stats.hoursSaved,
    openPrompt,
    markPending,
    formatHours,
  }

  return (
    <FeedbackContext.Provider value={value}>
      {children}
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="feedback-title"
          onClick={closePrompt}
          style={{ position: 'fixed', inset: 0, background: 'rgba(17,17,17,0.8)', zIndex: 10001, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <form onClick={e => e.stopPropagation()} onSubmit={submit} className="feedback-modal" style={{ position: 'relative', background: '#fff', border: '2px solid #111', borderRadius: 6, padding: '22px 22px 18px', width: '100%', maxWidth: 420 }}>
            <button
              type="button"
              onClick={closePrompt}
              aria-label="Close feedback"
              style={{ position: 'absolute', top: 8, right: 8, background: 'none', border: 'none', fontSize: 24, lineHeight: 1, cursor: 'pointer', color: '#111', fontWeight: 700 }}
            >×</button>
            <div style={{ fontSize: 34, lineHeight: 1, marginBottom: 8 }} aria-hidden="true">👍</div>
            <h3 id="feedback-title" style={{ margin: '0 0 6px', fontFamily: "'Montserrat', sans-serif", fontSize: 17 }}>Thanks for using the Hour Compiler!</h3>
            <p style={{ fontSize: 13, color: '#555', margin: '0 0 14px', lineHeight: 1.5 }}>How many hours did it save you this session? Share a quick review too — it helps us improve.</p>

            <label className="label" htmlFor="feedback-hours">Hours saved this session</label>
            <input
              id="feedback-hours"
              className="input"
              type="number"
              min="0"
              step="0.1"
              inputMode="decimal"
              placeholder="e.g. 4"
              value={hours}
              onChange={e => setHours(e.target.value)}
              disabled={submitting}
              style={{ borderWidth: 2, borderColor: '#000' }}
            />

            <label className="label" htmlFor="feedback-review" style={{ marginTop: 12, display: 'block' }}>Review (optional)</label>
            <textarea
              id="feedback-review"
              className="input"
              rows={3}
              maxLength={5000}
              placeholder="What did you like? What could be better?"
              value={review}
              onChange={e => setReview(e.target.value)}
              disabled={submitting}
              style={{ borderWidth: 2, borderColor: '#000', resize: 'vertical', minHeight: 80 }}
            />

            {error && <div role="alert" style={{ background: '#fce8e6', color: '#b3261e', padding: 10, border: '2px solid #000', marginTop: 12, fontSize: 13 }}>{error}</div>}
            {message && <div role="status" style={{ background: '#e6f4ea', color: '#137333', padding: 10, border: '2px solid #000', marginTop: 12, fontSize: 13 }}>{message}</div>}

            <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
              <button type="submit" className="btn" disabled={submitting}>
                {submitting ? 'Sending…' : 'Submit'}
              </button>
              <button type="button" className="btn btn-outline" onClick={closePrompt} disabled={submitting}>Not now</button>
            </div>
          </form>
        </div>
      )}
    </FeedbackContext.Provider>
  )
}
