import { app, type InvocationContext, type Timer } from "@azure/functions";
import { ManagedIdentityCredential } from "@azure/identity";
import { getPool } from "../db.js";

interface PendingNotification {
  id: string;
  recipient: string;
  subject: string;
  body_text: string;
  attempt_count: number;
}

app.timer("sendQueuedNotifications", {
  schedule: "0 */5 * * * *",
  handler: async (_timer: Timer, context: InvocationContext) => {
    const sender = process.env["GRAPH_SENDER_UPN"];
    if (!sender) {
      context.error("GRAPH_SENDER_UPN doit être configuré pour envoyer les notifications.");
      return;
    }

    const pool = getPool();
    const lockClient = await pool.connect();
    let notifications: PendingNotification[];
    try {
      await lockClient.query("BEGIN");
      const selected = await lockClient.query<PendingNotification>(
        `SELECT id, recipient, subject, body_text, attempt_count
         FROM notification_outbox
         WHERE state = 'PENDING' AND next_attempt_at <= now()
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED LIMIT 20`,
      );
      notifications = selected.rows;
      if (notifications.length > 0) {
        await lockClient.query(
          "UPDATE notification_outbox SET attempt_count = attempt_count + 1 WHERE id = ANY($1::uuid[])",
          [notifications.map((item) => item.id)],
        );
      }
      await lockClient.query("COMMIT");
    } catch (error) {
      await lockClient.query("ROLLBACK");
      throw error;
    } finally {
      lockClient.release();
    }

    if (notifications.length === 0) return;

    const credential = new ManagedIdentityCredential();
    const token = await credential.getToken("https://graph.microsoft.com/.default");
    if (!token) {
      throw new Error("Impossible d’obtenir un jeton Microsoft Graph avec l’identité managée.");
    }

    for (const notification of notifications) {
      try {
        const response = await fetch(
          `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              message: {
                subject: notification.subject,
                body: { contentType: "Text", content: notification.body_text },
                toRecipients: [{ emailAddress: { address: notification.recipient } }],
              },
              saveToSentItems: false,
            }),
          },
        );
        if (!response.ok) {
          throw new Error(`Microsoft Graph a répondu avec le statut ${response.status}.`);
        }
        await pool.query(
          "UPDATE notification_outbox SET state = 'SENT', sent_at = now() WHERE id = $1",
          [notification.id],
        );
      } catch (error) {
        const isFinalAttempt = notification.attempt_count + 1 >= 5;
        const retryMinutes = Math.min(60, 2 ** (notification.attempt_count + 1));
        await pool.query(
          `UPDATE notification_outbox
           SET state = $2,
               next_attempt_at = now() + ($3 * interval '1 minute')
           WHERE id = $1`,
          [notification.id, isFinalAttempt ? "FAILED" : "PENDING", retryMinutes],
        );
        context.error("Échec d’envoi d’une notification Graph.", {
          notificationId: notification.id,
          error,
        });
      }
    }
  },
});
