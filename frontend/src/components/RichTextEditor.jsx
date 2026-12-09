import React, { useEffect, useRef } from 'react'
import { sanitizeHtml } from '../utils/richText'

const INLINE_COMMANDS = [
  { cmd: 'bold', label: 'B', title: 'Bold (Ctrl+B)', style: { fontWeight: 800 } },
  { cmd: 'italic', label: 'I', title: 'Italic (Ctrl+I)', style: { fontStyle: 'italic' } },
  { cmd: 'underline', label: 'U', title: 'Underline (Ctrl+U)', style: { textDecoration: 'underline' } },
  { cmd: 'strikeThrough', label: 'S', title: 'Strikethrough', style: { textDecoration: 'line-through' } },
]

const LIST_COMMANDS = [
  { cmd: 'insertUnorderedList', label: '• List', title: 'Bulleted list' },
  { cmd: 'insertOrderedList', label: '1. List', title: 'Numbered list' },
]

export default function RichTextEditor({ value, onChange, placeholder }) {
  const ref = useRef(null)

  useEffect(() => {
    const el = ref.current
    if (!el || document.activeElement === el) return
    const next = sanitizeHtml(value || '')
    if (el.innerHTML !== next) el.innerHTML = next
  }, [value])

  const exec = (cmd, arg) => {
    const el = ref.current
    if (!el) return
    el.focus()
    document.execCommand(cmd, false, arg)
    onChange(sanitizeHtml(el.innerHTML))
  }

  const addLink = () => {
    const url = window.prompt('Link URL (https://...)')
    if (!url || !url.trim()) return
    exec('createLink', url.trim())
  }

  const handleInput = (e) => onChange(sanitizeHtml(e.currentTarget.innerHTML))

  return (
    <div className="rte">
      <div className="rte-toolbar" role="toolbar" aria-label="Text formatting">
        {INLINE_COMMANDS.map(c => (
          <button
            key={c.cmd}
            type="button"
            className="rte-btn"
            title={c.title}
            aria-label={c.title}
            style={c.style}
            onMouseDown={e => e.preventDefault()}
            onClick={() => exec(c.cmd)}
          >{c.label}</button>
        ))}
        <span className="rte-sep" aria-hidden="true" />
        {LIST_COMMANDS.map(c => (
          <button
            key={c.cmd}
            type="button"
            className="rte-btn"
            title={c.title}
            aria-label={c.title}
            onMouseDown={e => e.preventDefault()}
            onClick={() => exec(c.cmd)}
          >{c.label}</button>
        ))}
        <span className="rte-sep" aria-hidden="true" />
        <button
          type="button"
          className="rte-btn"
          title="Insert link"
          aria-label="Insert link"
          onMouseDown={e => e.preventDefault()}
          onClick={addLink}
        >Link</button>
        <button
          type="button"
          className="rte-btn"
          title="Clear formatting"
          aria-label="Clear formatting"
          onMouseDown={e => e.preventDefault()}
          onClick={() => exec('removeFormat')}
        >Clear</button>
      </div>
      <div
        ref={ref}
        className="rte-editor"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        data-placeholder={placeholder || 'Write content for this section...'}
        onInput={handleInput}
        onBlur={handleInput}
      />
    </div>
  )
}
