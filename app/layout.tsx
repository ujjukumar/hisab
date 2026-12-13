import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { PriceJobProvider, PriceRefresher } from '@/components/Prices/Prices';
import { TopBar } from '@/components/TopBar/TopBar';
import type { Theme } from '@/components/ThemeToggle/ThemeToggle';
import { ToastProvider } from '@/components/Toast/Toast';
import { getSession } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { isSampleData } from '@/lib/queries/settings';
import { fontClassNames } from './fonts';
import '@/styles/tokens.css';
import '@/styles/globals.css';

// Every page reads the local database, so none may be prerendered at build time.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Hisaab',
  description: 'A private record of money and investments.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

const THEME_INIT_SCRIPT = `(function(){try{var m=document.querySelector('meta[name="color-scheme"]');var s=localStorage.getItem('hisaab-theme');if(s==='light'||s==='dark'){if(m)m.content=s;document.documentElement.dataset.theme=s;}else{var c=document.cookie.split(';').some(function(x){return x.trim().indexOf('hisaab-theme=')===0;});if(!c){if(m)m.content='light dark';delete document.documentElement.dataset.theme;}}if(localStorage.getItem('hisaab-privacy')==='masked'){document.documentElement.dataset.privacy='masked';}}catch(e){}})();`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [session, cookieStore] = await Promise.all([getSession(), cookies()]);
  const savedTheme = cookieStore.get('hisaab-theme')?.value;
  const theme: Theme | null = savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : null;
  const canRefreshPrices =
    session?.activeProfile != null && canWriteProfile(session.activeProfile.role);

  return (
    <html lang="en-IN" className={fontClassNames} data-theme={theme ?? undefined} suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content={theme ?? 'light dark'} />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body>
        <ToastProvider>
          {session ? (
            <PriceJobProvider>
              <TopBar
                sampleData={await isSampleData()}
                theme={theme}
                user={{
                  displayName: session.user.displayName,
                  username: session.user.username,
                  role: session.user.role,
                }}
                profiles={session.accessibleProfiles.map((p) => ({
                  id: p.id,
                  name: p.name,
                  avatarColor: p.avatarColor,
                  isDefault: p.isDefault,
                  role: p.role,
                }))}
                activeProfile={
                  session.activeProfile
                    ? {
                        id: session.activeProfile.id,
                        name: session.activeProfile.name,
                        avatarColor: session.activeProfile.avatarColor,
                        isDefault: session.activeProfile.isDefault,
                        role: session.activeProfile.role,
                      }
                    : null
                }
              />
              <main>{children}</main>
              {canRefreshPrices && <PriceRefresher />}
            </PriceJobProvider>
          ) : (
            <main>{children}</main>
          )}
        </ToastProvider>
      </body>
    </html>
  );
}
