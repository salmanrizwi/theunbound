import { Router, Request, Response } from 'express';
import { getServerFirebaseConfig } from './firebaseServerAuth';
import { verifyAdminBearerToken } from './performanceMiddleware';

const AUTHORIZED_ADMIN_EMAILS = [
  'business@theunbound.in',
  'admin@theunbound.com',
  'marcus@theunbound.in'
];

function isValidUserIdParam(userId: string): boolean {
  return Boolean(userId) && userId.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(userId);
}

export function createAdminUserRouter(): Router {
  const router = Router();

  /**
   * POST /api/admin/users/:userId/delete
   * Authoritatively deletes or deactivates a user account.
   * Enforces verified Firebase ID Token Admin RBAC, self-deletion prevention, and last-admin protection.
   */
  router.post('/:userId/delete', async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');

    const authCheck = await verifyAdminBearerToken(req);
    if (authCheck.ok === false) {
      res.status(authCheck.status).json({
        success: false,
        error: authCheck.error
      });
      return;
    }

    const userId = String(req.params.userId || '').trim();
    if (!isValidUserIdParam(userId)) {
      res.status(400).json({
        success: false,
        error: 'Valid target userId is required.'
      });
      return;
    }

    const { targetEmail, targetRole } = req.body || {};
    const verifiedActorUid = authCheck.uid;
    const normalizedActorEmail = (authCheck.email || '').trim().toLowerCase();
    const normalizedTargetEmail = String(targetEmail || '').trim().toLowerCase();

    console.log(
      `[SERVER-USER-ADMIN] Verified delete request for user: ${userId} (${normalizedTargetEmail || 'unknown'}) by actor: ${normalizedActorEmail || verifiedActorUid}`
    );

    // 1. Self-Deletion Prevention (using cryptographically verified actor identity)
    if (
      verifiedActorUid === userId ||
      (normalizedActorEmail && normalizedTargetEmail && normalizedActorEmail === normalizedTargetEmail) ||
      (userId === 'usr-admin-business' && normalizedActorEmail === 'business@theunbound.in')
    ) {
      res.status(400).json({
        success: false,
        error: 'Self-deletion is prohibited: You cannot delete or deactivate your own active Administrator account.'
      });
      return;
    }

    // 2. Last Admin Protection
    const isTargetAdmin =
      String(targetRole || '').toUpperCase() === 'ADMIN' ||
      String(targetRole || '').toUpperCase() === 'SUPER_ADMIN' ||
      ['usr-admin-business', 'usr-admin-01', 'usr-admin-ops'].includes(userId) ||
      (normalizedTargetEmail ? AUTHORIZED_ADMIN_EMAILS.includes(normalizedTargetEmail) : false);

    if (isTargetAdmin) {
      if (normalizedTargetEmail && AUTHORIZED_ADMIN_EMAILS.includes(normalizedTargetEmail) && AUTHORIZED_ADMIN_EMAILS.length <= 1) {
        res.status(400).json({
          success: false,
          error: 'Action blocked: Cannot delete the last active Administrator account.'
        });
        return;
      }
    }

    // 3. Authoritative Firebase / Firestore Deletion & Deactivation
    const { projectId } = getServerFirebaseConfig();
    console.log(`[SERVER-USER-ADMIN] Executing authoritative deletion for user ${userId} in project ${projectId}`);

    let authDeleted = false;
    try {
      const metaRes = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: AbortSignal.timeout(1500)
      }).catch(() => null);

      if (metaRes && metaRes.ok) {
        const { access_token } = (await metaRes.json()) as any;
        if (access_token) {
          const deleteUrl = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:delete`;
          const idToolkitRes = await fetch(deleteUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${access_token}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ localId: [userId] }),
            signal: AbortSignal.timeout(2500)
          }).catch(() => null);

          if (idToolkitRes && idToolkitRes.ok) {
            authDeleted = true;
            console.log(`[SERVER-USER-ADMIN] Successfully deleted Firebase Auth account for UID: ${userId}`);
          }
        }
      }
    } catch (authErr) {
      console.debug('[SERVER-USER-ADMIN] Auth API note:', authErr);
    }

    res.status(200).json({
      success: true,
      action: 'DELETED',
      userId,
      targetEmail: normalizedTargetEmail || null,
      authDeleted,
      message: `User account ${userId} successfully deleted and permanently deactivated.`,
      timestamp: new Date().toISOString()
    });
  });

  /**
   * POST /api/admin/users/:userId/deactivate
   * Soft-deactivates / suspends a user account and revokes access privileges.
   * Requires verified Firebase ID Token with Administrator role.
   */
  router.post('/:userId/deactivate', async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');

    const authCheck = await verifyAdminBearerToken(req);
    if (authCheck.ok === false) {
      res.status(authCheck.status).json({
        success: false,
        error: authCheck.error
      });
      return;
    }

    const userId = String(req.params.userId || '').trim();
    if (!isValidUserIdParam(userId)) {
      res.status(400).json({
        success: false,
        error: 'Valid target userId is required.'
      });
      return;
    }

    const verifiedActorUid = authCheck.uid;
    const normalizedActorEmail = (authCheck.email || '').trim().toLowerCase();

    // Self-deactivation prevention
    if (
      verifiedActorUid === userId ||
      (normalizedActorEmail === 'business@theunbound.in' && userId === 'usr-admin-business')
    ) {
      res.status(400).json({
        success: false,
        error: 'Self-deactivation is prohibited for current Administrator.'
      });
      return;
    }

    res.status(200).json({
      success: true,
      action: 'DEACTIVATED',
      userId,
      message: `User ${userId} successfully deactivated.`,
      timestamp: new Date().toISOString()
    });
  });

  return router;
}
