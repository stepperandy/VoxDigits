import { createClientFromRequest } from 'npm:@base44/sdk@0.8.52';

/**
 * assignVpnSubscription — authorized agency operation.
 *
 * Creates an active VPN subscription for a client's team member. This used to be
 * done directly from the browser with the user's own session, which meant any
 * signed-in user (including a client_admin) could write an active
 * VPNSubscription record for their own email and self-grant VPN access.
 * The write now happens here, with the role checked server-side.
 */

const ALLOWED_ROLES = ['admin', 'super_admin', 'agency_admin'];
const PLAN_DEVICES = { basic: 2, standard: 3, premium: 5, advanced: 7, enterprise: 10 };
const PLAN_LABELS = { basic: 'Basic', standard: 'Standard', premium: 'Premium', advanced: 'Advanced', enterprise: 'Enterprise' };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    if (!ALLOWED_ROLES.includes(user.role)) {
      return Response.json({ error: 'Forbidden — agency administrators only' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const clientId = String(body.client_id || '');
    const planKey = String(body.plan || 'standard').trim().toLowerCase();

    if (!EMAIL_RE.test(email)) {
      return Response.json({ error: 'A valid team member email is required' }, { status: 400 });
    }
    if (!clientId) {
      return Response.json({ error: 'A client is required' }, { status: 400 });
    }
    if (!PLAN_DEVICES[planKey]) {
      return Response.json({ error: 'Unknown VPN plan' }, { status: 400 });
    }

    const maxDevices = Number(body.max_devices ?? PLAN_DEVICES[planKey]);
    if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 20) {
      return Response.json({ error: 'Max devices must be between 1 and 20' }, { status: 400 });
    }

    // The assigner must never write access onto their own account: that is the
    // exact self-granting path this endpoint exists to close.
    if (email === String(user.email || '').toLowerCase()) {
      return Response.json({ error: 'You cannot assign a VPN subscription to your own account' }, { status: 403 });
    }

    // A malformed id makes the query itself throw; treat it as "no such client".
    let client = null;
    try {
      const clients = await base44.asServiceRole.entities.Client.filter({ id: clientId });
      client = clients?.[0] || null;
    } catch {
      client = null;
    }
    if (!client) {
      return Response.json({ error: 'Client not found' }, { status: 404 });
    }

    const now = new Date();
    const subscription = await base44.asServiceRole.entities.VPNSubscription.create({
      user_email: email,
      plan: PLAN_LABELS[planKey],
      status: 'active',
      billing_cycle: 'yearly',
      max_devices: maxDevices,
      start_date: now.toISOString(),
      renewal_date: new Date(now.getTime() + YEAR_MS).toISOString(),
      notes: `Assigned to client: ${client.name} (ID: ${client.id})`,
    });

    await base44.asServiceRole.entities.SecurityLog.create({
      event_type: 'device_register',
      severity: 'info',
      message: `VPN access assigned to ${email} for ${client.name} (${PLAN_LABELS[planKey]} plan, ${maxDevices} devices)`,
      client_id: client.id,
      agency_id: client.agency_id,
    }).catch(() => {});

    return Response.json({
      success: true,
      subscription: { id: subscription.id, plan: subscription.plan, status: subscription.status },
    });
  } catch (error) {
    return Response.json({ error: error.message || 'Failed to assign VPN access' }, { status: 500 });
  }
}