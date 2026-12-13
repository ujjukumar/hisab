import 'server-only';
import { asc, count, desc, eq, gt } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  accounts,
  assets,
  profileMembers,
  profiles,
  sessions,
  transactions,
  users,
  type ProfileRole,
  type UserRole,
} from '@/lib/db/schema';

export type AdminProfileRow = {
  id: number;
  name: string;
  avatarColor: string;
  isDefault: boolean;
  archived: boolean;
  accountCount: number;
  assetCount: number;
  transactionCount: number;
  memberCount: number;
};

export type AdminUserMembership = {
  profileId: number;
  role: ProfileRole;
};

export type AdminUserRow = {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  activeSessionCount: number;
  memberships: AdminUserMembership[];
};

function countMap(rows: { key: number; n: number }[]): Map<number, number> {
  return new Map(rows.map((r) => [r.key, r.n]));
}

export function listProfilesForAdmin(): AdminProfileRow[] {
  const accountCounts = countMap(
    db.select({ key: accounts.profileId, n: count() }).from(accounts).groupBy(accounts.profileId).all(),
  );
  const assetCounts = countMap(
    db.select({ key: assets.profileId, n: count() }).from(assets).groupBy(assets.profileId).all(),
  );
  const txnCounts = countMap(
    db
      .select({ key: transactions.profileId, n: count() })
      .from(transactions)
      .groupBy(transactions.profileId)
      .all(),
  );
  const memberCounts = countMap(
    db
      .select({ key: profileMembers.profileId, n: count() })
      .from(profileMembers)
      .groupBy(profileMembers.profileId)
      .all(),
  );

  return db
    .select()
    .from(profiles)
    .orderBy(desc(profiles.isDefault), asc(profiles.archived), asc(profiles.name))
    .all()
    .map((p) => ({
      id: p.id,
      name: p.name,
      avatarColor: p.avatarColor,
      isDefault: p.isDefault === 1,
      archived: p.archived === 1,
      accountCount: accountCounts.get(p.id) ?? 0,
      assetCount: assetCounts.get(p.id) ?? 0,
      transactionCount: txnCounts.get(p.id) ?? 0,
      memberCount: memberCounts.get(p.id) ?? 0,
    }));
}

export function listUsersForAdmin(): AdminUserRow[] {
  const nowIso = new Date().toISOString();
  const sessionCounts = countMap(
    db
      .select({ key: sessions.userId, n: count() })
      .from(sessions)
      .where(gt(sessions.expiresAt, nowIso))
      .groupBy(sessions.userId)
      .all(),
  );

  const memberRows = db
    .select({
      userId: profileMembers.userId,
      profileId: profileMembers.profileId,
      role: profileMembers.role,
    })
    .from(profileMembers)
    .all();
  const membersByUser = new Map<number, AdminUserMembership[]>();
  for (const m of memberRows) {
    const list = membersByUser.get(m.userId) ?? [];
    list.push({ profileId: m.profileId, role: m.role });
    membersByUser.set(m.userId, list);
  }

  return db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      role: users.role,
      isActive: users.isActive,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(desc(eq(users.role, 'admin')), asc(users.username))
    .all()
    .map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      isActive: u.isActive === 1,
      createdAt: u.createdAt,
      activeSessionCount: sessionCounts.get(u.id) ?? 0,
      memberships: membersByUser.get(u.id) ?? [],
    }));
}
