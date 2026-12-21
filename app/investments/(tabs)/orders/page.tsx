import { Card } from '@/components/Card/Card';
import { DhanOrdersPanel } from '@/components/Investments/DhanOrdersPanel';
import { listDhanOrderAccounts } from '@/lib/actions/dhanOrders';
import { requireProfilePage } from '@/lib/auth/session';

export default async function InvestmentOrdersPage() {
  const { activeProfile, user } = await requireProfilePage();
  const isOwnerOrAdmin = activeProfile.role === 'owner' || user.role === 'admin';

  if (!isOwnerOrAdmin) {
    return (
      <div className="wrap page-body">
        <Card
          title="Owner access required"
          sub={`You are viewing ${activeProfile.name} with ${activeProfile.role} permissions.`}
        >
          <p>
            Only the profile owner or household admin can view live broker funds and place, modify,
            or cancel Dhan orders.
          </p>
        </Card>
      </div>
    );
  }

  const res = await listDhanOrderAccounts();
  const accounts = res.ok ? res.accounts : [];

  return (
    <div className="wrap page-body">
      {!res.ok ? (
        <Card title="Dhan configuration error">
          <p>{res.message}</p>
        </Card>
      ) : (
        <DhanOrdersPanel accounts={accounts} profileName={activeProfile.name} />
      )}
    </div>
  );
}
