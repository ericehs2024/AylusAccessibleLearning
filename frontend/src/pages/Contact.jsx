import React, { useState } from 'react'
import api from '../api'

export default function Contact() {
  const [email, setEmail] = useState('')
  const [branchUrl, setBranchUrl] = useState('')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [ok, setOk] = useState('')
  const [err, setErr] = useState('')

  const canSubmit = !!email.trim() && !!branchUrl.trim() && !!notes.trim() && !submitting

  const handleSubmit = async (e) => {
    e.preventDefault()
    setErr('')
    setOk('')
    if (!email.trim() || !branchUrl.trim() || !notes.trim()) {
      setErr('Email, Branch URL, and Notes are required')
      return
    }
    setSubmitting(true)
    try {
      const res = await api.post('/api/contact', {
        email: email.trim(),
        branchUrl: branchUrl.trim(),
        notes: notes.trim(),
      })
      setOk(res.data?.message || 'Thanks! We received your message.')
      setEmail('')
      setBranchUrl('')
      setNotes('')
    } catch (ex) {
      setErr(ex.response?.data?.error || 'Failed to send message. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="container" style={{ maxWidth: 640, padding: '32px 20px 60px' }}>
      <h2 style={{ fontFamily: "'Montserrat', sans-serif" }}>Contact us</h2>
      <p style={{ color: '#5f6368', fontSize: 14, lineHeight: 1.6, fontFamily: "'Lato', sans-serif" }}>
        Questions, feedback, or something we should know? Send us a note and we&rsquo;ll get back to you.
      </p>

      <form onSubmit={handleSubmit} className="wire-card" style={{ padding: 20, marginTop: 16 }} aria-label="Contact us form">
        <label className="label" htmlFor="contact-email">Email <span style={{ color: '#b3261e' }} aria-hidden="true">*</span></label>
        <input
          id="contact-email"
          type="email"
          className="input"
          placeholder="you@example.com"
          value={email}
          onChange={e => setEmail(e.target.value)}
          required
          aria-required="true"
          style={{ borderWidth: 2, borderColor: '#000' }}
        />

        <label className="label" htmlFor="contact-branch-url" style={{ marginTop: 12, display: 'block' }}>Branch URL <span style={{ color: '#b3261e' }} aria-hidden="true">*</span></label>
        <input
          id="contact-branch-url"
          className="input"
          placeholder="https://aylus.org/your-branch/"
          value={branchUrl}
          onChange={e => setBranchUrl(e.target.value)}
          required
          aria-required="true"
          style={{ borderWidth: 2, borderColor: '#000' }}
        />

        <label className="label" htmlFor="contact-notes" style={{ marginTop: 12, display: 'block' }}>Notes <span style={{ color: '#b3261e' }} aria-hidden="true">*</span></label>
        <textarea
          id="contact-notes"
          className="input"
          rows={5}
          placeholder="How can we help?"
          value={notes}
          onChange={e => setNotes(e.target.value)}
          required
          aria-required="true"
          style={{ borderWidth: 2, borderColor: '#000', resize: 'vertical', minHeight: 110 }}
        />

        {err && <div style={{ background: '#fce8e6', color: '#b3261e', padding: 10, border: '2px solid #000', marginTop: 12, fontSize: 13 }}>{err}</div>}
        {ok && <div role="status" style={{ background: '#e6f4ea', color: '#137333', padding: 10, border: '2px solid #000', marginTop: 12, fontSize: 13 }}>{ok}</div>}

        <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
          <button type="submit" className="btn" disabled={!canSubmit}>
            {submitting ? 'Sending…' : 'Send Message'}
          </button>
        </div>
        <p style={{ fontSize: 12, color: '#5f6368', marginTop: 10 }}>All fields are required. Up to 3 submissions per day.</p>
      </form>
    </div>
  )
}
