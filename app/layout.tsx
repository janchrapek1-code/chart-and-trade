import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { THEME_KEY } from '@/components/theme';
import './globals.css';

export const metadata: Metadata = { title: 'Chart and Trade' };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* The app has its own dark mode, so the Dark Reader add-on should leave it alone */}
        <meta name="darkreader-lock" />
        {/* Before the page is shown, so that light mode doesn't start with a dark flash */}
        <script dangerouslySetInnerHTML={{ __html: `try { if (localStorage.getItem('${THEME_KEY}') === 'light') document.documentElement.dataset.theme = 'light'; } catch {}` }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
