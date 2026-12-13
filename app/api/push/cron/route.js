import webpush from "web-push";
import { timingSafeEqual } from "node:crypto";
import { pushConfig, validSubscription } from "../../../../lib/push-server";
import { readOrdinaryState, syncPage, writeOrdinaryState } from "../../../../lib/sync-server";

const cronState = globalThis.__workbenchPushCronState || { running: false };
globalThis.__workbenchPushCronState = cronState;

function authorized(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const provided = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function deletedPlanIds(items) {
  return new Set(Array.isArray(items["deletedIds:plans"]) ? items["deletedIds:plans"] : []);
}

async function saveReceipts(config, current, receipts) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) current = await readOrdinaryState(config);
    if (!Array.isArray(current.items.plans)) return true;
    const deleted = deletedPlanIds(current.items);
    let changed = false;
    const plans = current.items.plans.map(plan => {
      const receipt = receipts.get(plan?.id);
      if (!receipt || deleted.has(plan.id) || plan.reminderSentAt || plan.reminderAt !== receipt.reminderAt) return plan;
      changed = true;
      return { ...plan, reminderSentAt: receipt.sentAt };
    });
    if (!changed || await writeOrdinaryState(config, current, { plans })) return true;
  }
  return false;
}

export async function GET(request) {
  if (!authorized(request)) return Response.json({ error: "未授权" }, { status: 401 });
  const config = pushConfig();
  if (!config) return Response.json({ error: "推送服务尚未配置" }, { status: 503 });
  if (cronState.running) return Response.json({ error: "提醒任务正在执行" }, { status: 409 });
  cronState.running = true;
  try {
    const now = Date.now();
    const { data: subscriptions, error: subError } = await config.supabase.from("push_subscriptions").select("endpoint,subscription,user_id");
    if (subError) return Response.json({ error: "推送订阅读取失败" }, { status: 500 });
    const targetsByUser = new Map();
    for (const item of subscriptions || []) {
      if (!item.user_id || !validSubscription(item.subscription)) continue;
      if (!targetsByUser.has(item.user_id)) targetsByUser.set(item.user_id, []);
      targetsByUser.get(item.user_id).push(item);
    }
    let sent = 0;
    for (const [userId, targets] of targetsByUser) {
      const account = { supabase: config.supabase, page: syncPage, userId };
      const current = await readOrdinaryState(account);
      if (!Array.isArray(current.items.plans)) continue;
      const deleted = deletedPlanIds(current.items);
      const receipts = new Map();
      for (const plan of current.items.plans) {
        if (!plan?.id || deleted.has(plan.id) || receipts.has(plan.id)) continue;
        const reminderAt = String(plan.reminderAt || "").replace(/^(\d{4}-\d{2}-\d{2})$/, "$1T00:00:00");
        const at = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(reminderAt) ? reminderAt : `${reminderAt}+08:00`);
        const due = reminderAt && !plan.reminderSentAt && at <= now;
        if (!due || plan.status === "已完成") continue;
        const payload = JSON.stringify({ title: "工作台提醒", body: plan.title || "有一项任务到时间了", url: "/" });
        let delivered = false;
        for (const item of targets) {
          try { await webpush.sendNotification(item.subscription, payload); sent += 1; delivered = true; }
          catch (error) {
            if ([404, 410].includes(error.statusCode)) await config.supabase.from("push_subscriptions").delete().eq("endpoint", item.endpoint);
          }
        }
        if (delivered) receipts.set(plan.id, { reminderAt: plan.reminderAt, sentAt: new Date().toISOString() });
      }
      if (receipts.size && !await saveReceipts(account, current, receipts)) {
        return Response.json({ error: "提醒已发送，计划正在被其他设备更新，回执暂未保存" }, { status: 409 });
      }
    }
    return Response.json({ ok: true, sent });
  } catch {
    return Response.json({ error: "提醒记录读写失败，请稍后重试" }, { status: 500 });
  } finally {
    cronState.running = false;
  }
}
