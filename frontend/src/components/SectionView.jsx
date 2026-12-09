import React from 'react'
import { hasRichText, sanitizeHtml } from '../utils/richText'

export default function SectionView({ sections }){
  if(!sections || sections.length===0) return <p style={{color:'#5f6368'}}>No content yet.</p>
  return (
    <div>
      {sections.map((s, idx)=>(
        <div key={s.id || idx} style={{marginBottom:18}}>
          {s.image && <img src={s.image} alt="" className="section-img" />}
          {hasRichText(s.text)
            ? <div className="rich-text" dangerouslySetInnerHTML={{ __html: sanitizeHtml(s.text) }} />
            : <p style={{whiteSpace:'pre-wrap', overflowWrap:'anywhere', wordBreak:'break-word'}}>{s.text}</p>}
        </div>
      ))}
    </div>
  )
}
