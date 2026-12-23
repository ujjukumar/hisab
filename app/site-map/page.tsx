import type { Metadata } from 'next';
import { PageHead } from '@/components/PageHead/PageHead';
import { requirePageSession } from '@/lib/auth/session';
import styles from './page.module.css';

export const metadata: Metadata = { title: 'Site map · Hisaab' };

export default async function SiteMapPage() {
  await requirePageSession();

  return (
    <>
      <PageHead
        title="Site map"
        sub="Interactive map of routes, layers, database tables, and external jobs."
        actions={
          <a
            className={styles.openLink}
            href="/api/site-map"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open full screen
          </a>
        }
      />
      <div className={styles.body}>
        <iframe
          className={styles.frame}
          src="/api/site-map"
          title="Hisaab interactive architecture map"
        />
      </div>
    </>
  );
}
