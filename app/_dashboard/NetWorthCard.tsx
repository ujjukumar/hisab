import { Card, MoreLink } from '@/components/Card/Card';
import { SegmentedLinks } from '@/components/Chips/Chips';
import { LineChart } from '@/components/charts/LineChart';
import { AddInvestmentButton } from '@/components/InvestmentDrawer/InvestmentDrawer';
import { Rows, type Row } from '@/components/Rows/Rows';
import { WealthBridge } from '@/components/WealthBridge/WealthBridge';
import type { IsoDate } from '@/lib/domain/dates';
import { formatDay, formatINRSigned, formatShortINR, gainClass } from '@/lib/domain/format';
import { linePoints, PERIOD_LABELS, seriesCadence, type Period } from '@/lib/domain/performance';
import styles from '../page.module.css';

type WorthPoint = { date: IsoDate; invested: number; worth: number };

export function NetWorthCard({
  period,
  periodItems,
  netWorth,
  worthChange,
  worthFrom,
  market,
  worthPoints,
  chartFrom,
  asOf,
  hasRows,
  up,
  down,
  readOnly = false,
}: {
  period: Period;
  periodItems: { href: string; label: string; current: boolean }[];
  netWorth: number;
  worthChange: number;
  worthFrom: IsoDate;
  market: number;
  worthPoints: WorthPoint[];
  chartFrom: IsoDate | null;
  asOf: IsoDate;
  hasRows: boolean;
  up: Row[];
  down: Row[];
  readOnly?: boolean;
}) {
  return (
    <Card
      span={8}
      className={styles.heroCard}
      title="Net worth"
      action={<SegmentedLinks label="Net worth period" items={periodItems} />}
      footer={<MoreLink href="/investments">See investments</MoreLink>}
    >
      <div className={styles.worth}>
        <strong className={styles.worthValue} data-amount>
          {formatShortINR(netWorth)}
        </strong>
        <span className={`${styles.worthBadge} ${gainClass(worthChange)}`} data-amount>
          {formatINRSigned(worthChange)}
        </span>
        <span className={styles.worthOver}>over {PERIOD_LABELS[period]}</span>
      </div>
      <WealthBridge
        start={netWorth - worthChange}
        market={market}
        end={netWorth}
        startLabel={formatDay(worthFrom)}
      />
      <LineChart
        mode="netWorth"
        compact
        points={linePoints(worthPoints, seriesCadence(chartFrom, asOf))}
      />
      {!hasRows ? (
        <div className={styles.empty}>
          <p>
            {readOnly
              ? 'No investments in this profile yet.'
              : 'Add an investment to see what markets did to your money.'}
          </p>
          <AddInvestmentButton />
        </div>
      ) : up.length + down.length > 0 ? (
        <div className={styles.moved}>
          <section aria-labelledby="moved-up">
            <h3 id="moved-up">Rose most</h3>
            {up.length ? <Rows rows={up} compact /> : <p className={styles.none}>Nothing rose.</p>}
          </section>
          <section aria-labelledby="moved-down" className={styles.movedCol}>
            <h3 id="moved-down">Fell most</h3>
            {down.length ? (
              <Rows rows={down} compact />
            ) : (
              <p className={styles.none}>Nothing fell.</p>
            )}
          </section>
        </div>
      ) : (
        <p className={styles.none}>No holding moved over {PERIOD_LABELS[period]}.</p>
      )}
    </Card>
  );
}
