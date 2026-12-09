const ALLOWED_TAGS = new Set([
  'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL',
  'P', 'BR', 'DIV', 'SPAN', 'HR',
  'UL', 'OL', 'LI',
  'A', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'BLOCKQUOTE', 'CODE', 'PRE',
])

const ALLOWED_ATTRS = {
  A: new Set(['href', 'title']),
}

const DROP_SELECTOR = 'script,style,iframe,object,embed,link,meta,form,input,button,textarea,select'

const RICH_TAG_RE = /<\/?(?:b|strong|i|em|u|s|strike|del|p|br|div|span|ul|ol|li|a|h[1-6]|blockquote|code|pre|hr)\b[^>]*>/i

export function hasRichText(value) {
  return RICH_TAG_RE.test(String(value || ''))
}

export function sanitizeHtml(value) {
  const raw = String(value || '')
  if (!raw) return ''

  const doc = new DOMParser().parseFromString(`<div id="__rt_root__">${raw}</div>`, 'text/html')
  const root = doc.getElementById('__rt_root__')
  if (!root) return ''

  root.querySelectorAll(DROP_SELECTOR).forEach(el => el.remove())

  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (!root.contains(el)) continue
    if (ALLOWED_TAGS.has(el.tagName)) continue
    const parent = el.parentNode
    if (!parent) continue
    while (el.firstChild) parent.insertBefore(el.firstChild, el)
    parent.removeChild(el)
  }

  root.querySelectorAll('*').forEach(el => {
    const allowed = ALLOWED_ATTRS[el.tagName]
    for (const attr of Array.from(el.attributes)) {
      if (!allowed || !allowed.has(attr.name.toLowerCase())) el.removeAttribute(attr.name)
    }
    if (el.tagName === 'A') {
      const href = (el.getAttribute('href') || '').trim()
      if (!href || !/^(https?:\/\/|mailto:|\/)/i.test(href)) {
        el.removeAttribute('href')
      } else {
        el.setAttribute('href', href)
        el.setAttribute('target', '_blank')
        el.setAttribute('rel', 'noopener noreferrer')
      }
    }
  })

  return root.innerHTML
}
