// 每日巡查日報表：自動寄送 Excel 給隊長（班長）。
// 部署：supabase functions deploy daily-report --no-verify-jwt
// 觸發方式：
//   1. 排程（supabase/cron.sql）每 5 分鐘呼叫一次，到了設定的寄送時間才寄出，同一天只寄一次
//   2. 管理後台「立即寄送」：由班長或管理者登入後手動觸發
//   3. 測試寄送：帶排程密語（x-cron-secret）並傳入 {"test": true}，立即寄出當天報表
// 需要的環境變數（Supabase → Edge Functions → Secrets）：
//   GMAIL_USER          （建議）寄件用的 Gmail 地址；與下一項都有設定時改用 Gmail 寄出，可寄給任何信箱
//   GMAIL_APP_PASSWORD  該 Gmail 的 16 碼「應用程式密碼」（需先開啟兩步驟驗證）
//   RESEND_API_KEY      未設定 Gmail 時改用寄信服務 Resend（網域未驗證時只能寄到 Resend 註冊信箱）
//   REPORT_FROM         Resend 寄件人，例如「校園巡邏系統 <patrol@你的網域>」
//   REPORT_CRON_SECRET  排程呼叫用的密語，需與 cron.sql 相同
//   ORG_NAME            （選填）報表標題的單位名稱，預設「元智大學」
import ExcelJS from 'npm:exceljs@4.4.0';
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { applyWindow, buildWorkbook, DEFAULT_REPORT_SETTINGS, dutyWindow, emailHtml, isSendDue, reportFileName, summarize, targetReportDay } from '../_shared/report.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const PROFILE = 'profiles!{t}_user_id_fkey(staff_no,name)';
const prof = (t: string) => PROFILE.replace('{t}', t);

// deno-lint-ignore no-explicit-any
export async function loadReportData(db: any, day: string, dayStartHour: number) {
  const { from, to } = dutyWindow(day, dayStartHour);
  const F = from.toISOString(), T = to.toISOString();
  const chk = (r: { data: unknown; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data as any[]; };
  const [patrols, incidents, sos, routes, cps] = await Promise.all([
    db.from('patrols').select(`*, ${prof('patrols')}`).gte('started_at', new Date(from.getTime() - 36 * 3600000).toISOString()).lt('started_at', T)
      .or(`ended_at.is.null,ended_at.gte.${F}`).is('voided_at', null).order('started_at').then(chk),
    db.from('incidents').select(`*, ${prof('incidents')}, patrol:patrols(voided_at)`).gte('created_at', F).lt('created_at', T).order('created_at').then(chk),
    db.from('sos_alerts').select(`*, ${prof('sos_alerts')}`).gte('created_at', F).lt('created_at', T).order('created_at').then(chk),
    db.from('routes').select('id,name,route_points(checkpoint_id)').then(chk),
    db.from('checkpoints').select('id,code,name').then(chk),
  ]);
  const ids = patrols.map((p: any) => p.id);
  const scans = ids.length
    ? chk(await db.from('scans').select(`*, checkpoint:checkpoints(code,name), ${prof('scans')}`).in('patrol_id', ids).gte('server_at', F).lt('server_at', T).order('server_at'))
    : [];
  const rById = Object.fromEntries(routes.map((r: any) => [r.id, r]));
  const w = applyWindow(
    patrols.map((p: any) => ({ ...p, profile: p.profiles, route_name: rById[p.route_id]?.name || '', point_count: rById[p.route_id]?.route_points.length || 0 })),
    scans.map((s: any) => ({ ...s, profile: s.profiles })), from, to);
  return {
    day, dayStartHour,
    patrols: w.patrols,
    scans: w.scans,
    // 已作廢巡邏場次所屬的異常回報不列入日報表
    incidents: incidents.filter((i: any) => !i.patrol?.voided_at).map((i: any) => ({ ...i, profile: i.profiles })),
    sos: sos.map((s: any) => ({ ...s, profile: s.profiles })),
    checkpointNames: Object.fromEntries(cps.map((c: any) => [c.id, `${c.code} ${c.name}`])),
  };
}

function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const FROM_NAME = '元智校園巡邏系統';

// 以 Gmail 寄出（SMTP，連接埠 465）。只在設定 GMAIL_USER 與 GMAIL_APP_PASSWORD 時載入，未設定時不影響 Resend 寄送
async function sendViaGmail(user: string, pass: string, to: string[], subject: string, html: string, filename: string, content: ArrayBuffer) {
  const { default: nodemailer } = await import('npm:nodemailer@6.9.16');
  const transport = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass: pass.replace(/\s/g, '') } });
  try {
    await transport.sendMail({ from: { name: FROM_NAME, address: user }, to: to.join(','), subject, html,
      attachments: [{ filename, content: new Uint8Array(content) }] });
  } catch (e) {
    // deno-lint-ignore no-explicit-any
    const err = e as any;
    if (err?.responseCode === 535 || err?.code === 'EAUTH') throw new Error('Gmail 登入失敗：請確認 GMAIL_USER 與 16 碼應用程式密碼正確，且已開啟兩步驟驗證');
    throw new Error(`Gmail 寄信失敗：${String(err?.message ?? e).slice(0, 200)}`);
  } finally { transport.close(); }
}

async function sendMail(to: string[], subject: string, html: string, filename: string, content: ArrayBuffer) {
  const gUser = Deno.env.get('GMAIL_USER'), gPass = Deno.env.get('GMAIL_APP_PASSWORD');
  if (gUser && gPass) return sendViaGmail(gUser, gPass, to, subject, html, filename, content);
  const key = Deno.env.get('RESEND_API_KEY');
  if (!key) throw new Error('尚未設定寄信帳號（GMAIL_USER／GMAIL_APP_PASSWORD 或 RESEND_API_KEY）');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('REPORT_FROM') || '校園巡邏系統 <onboarding@resend.dev>', to, subject, html,
      attachments: [{ filename, content: toBase64(content) }] }),
  });
  if (!res.ok) {
    const raw = await res.text();
    // 寄件網域未驗證時，Resend 只允許寄到註冊帳號的信箱
    if (res.status === 403 && /verify a domain|testing emails/i.test(raw)) throw new Error('寄件網域尚未驗證，目前只能寄到 Resend 註冊信箱');
    throw new Error(`寄信失敗：${res.status} ${raw.slice(0, 200)}`);
  }
}

// 逐一寄給每位收件人：其中一位失敗（例如信箱錯誤、網域未驗證）不影響其他人收到
async function sendEach(to: string[], subject: string, html: string, filename: string, content: ArrayBuffer) {
  const sent: string[] = [], failed: { to: string; error: string }[] = [];
  for (const [i, addr] of to.entries()) {
    if (i) await new Promise(r => setTimeout(r, 600));   // 避免超過寄信服務的每秒請求上限
    try { await sendMail([addr], subject, html, filename, content); sent.push(addr); }
    catch (e) { failed.push({ to: addr, error: String((e as Error).message ?? e) }); }
  }
  return { sent, failed };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = Deno.env.get('SUPABASE_URL')!;
  const db = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const org = Deno.env.get('ORG_NAME') ?? '元智大學';
  let trigger = 'cron', day = '';
  try {
    const body = await req.json().catch(() => ({}));
    const { data: row } = await db.from('report_settings').select('*').eq('id', 1).single();
    const settings = { ...DEFAULT_REPORT_SETTINGS, ...(row ?? {}) };
    const startHour = settings.day_start_hour;

    const secret = Deno.env.get('REPORT_CRON_SECRET');
    if (secret && req.headers.get('x-cron-secret') === secret && body.test === true) {
      // 測試寄送：持有排程密語者可立即寄出當天報表，不受寄送時間限制，也不影響當晚的自動寄送
      trigger = 'test';
      day = targetReportDay(settings);
    } else if (secret && req.headers.get('x-cron-secret') === secret) {
      if (!settings.enabled) return json({ skipped: '自動寄送未啟用' });
      if (!isSendDue(settings)) return json({ skipped: '尚未到寄送時間' });
      day = targetReportDay(settings);
      const { data: done } = await db.from('report_runs').select('id').eq('report_day', day).eq('trigger', 'cron').eq('status', 'sent').limit(1);
      if (done?.length) return json({ skipped: '此勤務日已寄送' });
    } else {
      // 手動觸發：需為登入中的班長或管理者
      const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } });
      const { data: { user } } = await asUser.auth.getUser();
      if (!user) return json({ error: '請重新登入' }, 401);
      const { data: me } = await db.from('profiles').select('role,active').eq('id', user.id).single();
      if (!me?.active || !['supervisor', 'admin'].includes(me.role)) return json({ error: '權限不足' }, 403);
      trigger = 'manual';
      day = /^\d{4}-\d{2}-\d{2}$/.test(body.day ?? '') ? body.day : targetReportDay(settings);
    }

    const recipients: string[] = (body.to?.length && trigger === 'manual') ? body.to : settings.recipients;
    if (!recipients.length) throw new Error('尚未設定收件人');

    const data = await loadReportData(db, day, startHour);
    const s = summarize(data);
    const wb = await buildWorkbook(ExcelJS, data, org);
    const buf = await wb.xlsx.writeBuffer();
    const subject = `【巡查日報】${day}｜${s.patrols} 場、完成率 ${s.completion}、異常 ${s.abnormal} 件${s.sos ? `、SOS ${s.sos} 次` : ''}`;
    const { sent, failed } = await sendEach(recipients, subject, emailHtml(data, org), reportFileName(day), buf);
    const failMsg = failed.map(f => `${f.to}：${f.error}`).join('；');
    if (!sent.length) throw new Error(failMsg);
    await db.from('report_runs').insert({ report_day: day, trigger, recipients: sent, status: 'sent', error: failMsg || null });
    return json({ sent: true, day, recipients: sent, failed });
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    if (day) await db.from('report_runs').insert({ report_day: day, trigger, status: 'failed', error: msg });
    return json({ error: msg }, 500);
  }
});
