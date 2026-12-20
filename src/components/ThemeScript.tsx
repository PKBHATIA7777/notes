// ============================================================
// src/components/ThemeScript.tsx
// Renders an inline <script> that applies the dark class before
// first paint — no flash of wrong theme.
// Must be a Server Component (no 'use client').
// ============================================================

export function ThemeScript({ nonce }: { nonce?: string }) {
  const script = `
(function(){
  try {
    var t = localStorage.getItem('theme');
    if (t === 'dark' || (t !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
      document.documentElement.classList.add('dark');
    }
  } catch(e){}
})();
`.trim();

  // biome-ignore lint/security/noDangerouslySetInnerHtml: intentional inline script
  return (
    <script
      nonce={nonce}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: script }}
    />
  );
}
