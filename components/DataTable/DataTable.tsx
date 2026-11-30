import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon/Icon';
import { sortRows } from './sorting';
import styles from './DataTable.module.css';

export type SortDirection = 'asc' | 'desc';
export type TableSort = { key: string; dir: SortDirection };
export type SortOption<T> = {
  key: string;
  header: ReactNode;
  sub?: ReactNode;
  sortValue: (row: T) => string | number | null;
};

export function tableSortFromParams(
  params: URLSearchParams,
  keys: readonly string[],
  keyParam = 'sort',
  dirParam = 'dir',
): TableSort | undefined {
  const key = params.get(keyParam);
  if (!key || !keys.includes(key)) return undefined;
  return { key, dir: params.get(dirParam) === 'asc' ? 'asc' : 'desc' };
}

export function tableSortHref(
  pathname: string,
  search: string,
  key: string,
  dir: SortDirection,
  keyParam = 'sort',
  dirParam = 'dir',
): string {
  const params = new URLSearchParams(search);
  params.set(keyParam, key);
  params.set(dirParam, dir);
  return `${pathname}?${params.toString()}`;
}

export type Column<T> = {
  key: string;
  header: ReactNode;
  /** Small uppercase line under the header, e.g. 'per unit'. */
  sub?: ReactNode;
  align?: 'l' | 'r';
  sortable?: boolean;
  sortValue?: (row: T) => string | number | null;
  sortOptions?: SortOption<T>[];
  cell: (row: T) => ReactNode;
};

export type DataTableProps<T> = {
  title?: ReactNode;
  actions?: ReactNode;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  /** Current sort. Headers become links built by `sortHref`. */
  sort?: { key: string; dir: SortDirection };
  sortHref?: (key: string, dir: SortDirection) => string;
  /** Used for in-place sorting in client-owned preview tables. */
  onSort?: (key: string, dir: SortDirection) => void;
  /** Shown in place of the body when there are no rows. */
  empty?: ReactNode;
  footer?: ReactNode;
  /** Per-row actions menu in the last column. */
  menu?: (row: T) => ReactNode;
  /** Narrower minimum width, used by the money table. */
  narrow?: boolean;
};

export function DataTable<T>({
  title,
  actions,
  columns,
  rows,
  rowKey,
  sort,
  sortHref,
  onSort,
  empty,
  footer,
  menu,
  narrow,
}: DataTableProps<T>) {
  const span = columns.length + (menu ? 1 : 0);
  const sortColumn = sort && columns.find((column) => column.key === sort.key && column.sortValue);
  const sortOption = sort && columns
    .flatMap((column) => column.sortOptions ?? [])
    .find((option) => option.key === sort.key);
  const sortedRows = sortColumn || sortOption
    ? sortRows(rows, sortOption?.sortValue ?? sortColumn!.sortValue!, sort.dir)
    : rows;

  return (
    <div className={styles.tableCard}>
      {(title || actions) && (
        <div className={styles.head}>
          {title && <h2 className={styles.title}>{title}</h2>}
          {actions && <div className={styles.headActions}>{actions}</div>}
        </div>
      )}
      <div className={styles.scroll}>
        <table className={`${styles.tbl} ${narrow ? styles.money : ''}`}>
          <thead>
            <tr>
              {columns.map((col) => {
                const options = col.sortOptions ?? (col.sortable ? [{
                  key: col.key,
                  header: col.header,
                  sub: col.sub,
                  sortValue: col.sortValue!,
                }] : []);
                const active = options.some((option) => option.key === sort?.key);
                const ariaSort = active
                  ? sort?.dir === 'asc'
                    ? 'ascending'
                    : 'descending'
                  : undefined;
                return (
                  <th
                    key={col.key}
                    className={col.align === 'l' ? 'l' : undefined}
                    aria-sort={ariaSort}
                    scope="col"
                  >
                    {options.length > 0 ? (
                      <span className={options.length > 1 ? styles.sortOptions : undefined}>
                        {options.map((option) => {
                          const optionActive = sort?.key === option.key;
                          const nextDir: SortDirection =
                            optionActive && sort?.dir === 'desc' ? 'asc' : 'desc';
                          const label = (
                            <>
                              <span>{option.header}</span>
                              {option.sub && <span className={styles.sub}>{option.sub}</span>}
                            </>
                          );
                          const icon = (
                            <Icon
                              name="sort"
                              className={`${styles.sort} ${
                                optionActive
                                  ? sort.dir === 'asc'
                                    ? styles.sortAscending
                                    : styles.sortDescending
                                  : ''
                              }`}
                            />
                          );
                          return sortHref ? (
                            <Link key={option.key} className={styles.thBtn} href={sortHref(option.key, nextDir)}>
                              {label}
                              {icon}
                            </Link>
                          ) : onSort ? (
                            <button
                              key={option.key}
                              className={styles.thBtn}
                              type="button"
                              onClick={() => onSort(option.key, nextDir)}
                            >
                              {label}
                              {icon}
                            </button>
                          ) : (
                            <span key={option.key}>{label}</span>
                          );
                        })}
                      </span>
                    ) : (
                      <>
                        <span>{col.header}</span>
                        {col.sub && <span className={styles.sub}>{col.sub}</span>}
                      </>
                    )}
                  </th>
                );
              })}
              {menu && (
                <th className={styles.menuCol} scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr className={styles.emptyRow}>
                <td colSpan={span}>{empty ?? 'Nothing here yet'}</td>
              </tr>
            ) : (
              sortedRows.map((row) => (
                <tr key={rowKey(row)}>
                  {columns.map((col) => (
                    <td key={col.key} className={col.align === 'l' ? 'l' : 'r'}>
                      {col.cell(row)}
                    </td>
                  ))}
                  {menu && <td className="r">{menu(row)}</td>}
                </tr>
              ))
            )}
          </tbody>
          {footer && rows.length > 0 && <tfoot>{footer}</tfoot>}
        </table>
      </div>
    </div>
  );
}

/* ---------- cell helpers, so pages do not repeat the class names ---------- */

export function Amount({
  children,
  tone,
  sub,
  subTone,
}: {
  children: ReactNode;
  tone?: 'pos' | 'neg' | 'muted' | '';
  sub?: ReactNode;
  subTone?: 'pos' | 'neg' | '';
}) {
  return (
    <>
      <span className={`${styles.cellMain} ${tone ?? ''}`} data-amount>
        {children}
      </span>
      {sub && (
        <span className={`${styles.cellSub} ${subTone ?? ''}`} data-amount>
          {sub}
        </span>
      )}
    </>
  );
}

export function NameCell({
  href,
  name,
  sub,
  color,
}: {
  href?: string;
  name: ReactNode;
  sub?: ReactNode;
  color?: string;
}) {
  return (
    <span className={styles.nameCell}>
      {color && <i className="dot" style={{ background: color }} aria-hidden="true" />}
      <span>
        {href ? (
          <Link className={styles.nameLink} href={href}>
            {name}
          </Link>
        ) : (
          <span className={styles.desc}>{name}</span>
        )}
        {sub && <span className={styles.nameSub}>{sub}</span>}
      </span>
    </span>
  );
}

export function DescCell({ desc, note }: { desc: ReactNode; note?: ReactNode }) {
  return (
    <>
      <span className={styles.desc}>{desc}</span>
      {note && <span className={styles.nameSub}>{note}</span>}
    </>
  );
}

export function DateCell({ children }: { children: ReactNode }) {
  return <span className={styles.dateCell}>{children}</span>;
}

export function CategoryChip({ name, color }: { name: ReactNode; color?: string }) {
  return (
    <span className={styles.catChip}>
      {color && <i className="dot" style={{ background: color }} aria-hidden="true" />}
      {name}
    </span>
  );
}

/** The filter row above a table. `label` names it as a search landmark. */
export function Filters({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div className={styles.filters} role={label ? 'search' : undefined} aria-label={label}>
      {children}
    </div>
  );
}

export const tableStyles = styles;
