'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

type Pref = 'system' | 'light' | 'dark';
const KEY = 'rs-theme';

/** Runs before paint to avoid a theme flash. */
export function ThemeScript() {
  const code = `(function(){try{var p=localStorage.getItem('${KEY}')||'system';var d=p==='dark'||(p==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){}})();`;
  // biome-ignore lint/security/noDangerouslySetInnerHtml: static, trusted theme bootstrap
  return <script dangerouslySetInnerHTML={{ __html: code }} />;
}

function apply(pref: Pref) {
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function ThemeToggle() {
  const [pref, setPref] = useState<Pref>('system');
  useEffect(() => {
    let p: Pref = 'system';
    try {
      p = (localStorage.getItem(KEY) as Pref) || 'system';
    } catch {}
    setPref(p);
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      let cur: Pref = 'system';
      try {
        cur = (localStorage.getItem(KEY) as Pref) || 'system';
      } catch {}
      if (cur === 'system') apply('system');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const next: Record<Pref, Pref> = { system: 'light', light: 'dark', dark: 'system' };
  const Icon = pref === 'dark' ? Moon : pref === 'light' ? Sun : Monitor;
  const label = { system: 'Theme: match system', light: 'Theme: light', dark: 'Theme: dark' }[pref];
  return (
    <button
      type="button"
      className="btn btn-ghost btn-icon btn-sm"
      aria-label={`${label}. Switch theme.`}
      title={label}
      onClick={() => {
        const n = next[pref];
        setPref(n);
        try {
          localStorage.setItem(KEY, n);
        } catch {}
        apply(n);
      }}
    >
      <Icon size={17} strokeWidth={1.75} aria-hidden />
    </button>
  );
}
