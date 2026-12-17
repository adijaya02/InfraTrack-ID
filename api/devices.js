const ALLOWED_CATEGORIES = [
  'Komputer',
  'Panel',
  'Monitor',
  'Printer',
  'Switch',
  'Router',
  'NVR',
  'UPS',
  'Lainnya'
];

const ALLOWED_STATUSES = ['Normal', 'Standby', 'Service', 'Rusak', 'Disposal'];
const ALLOWED_LOAN_TYPES = ['TETAP', 'SPARE', 'PINJAMAN'];
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(val) {
  return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function getSupabaseConfig() {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    ''
  ).trim();
  const key = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!url || !key) {
    throw new Error(
      'Konfigurasi Supabase belum lengkap di Vercel Environment Variables (SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY).'
    );
  }

  return {
    baseUrl: url.replace(/\/+$/, ''),
    key
  };
}

async function supabaseRequest(path, { method = 'GET', body = null, prefer = null } = {}) {
  const { baseUrl, key } = getSupabaseConfig();
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json'
  };

  if (prefer) {
    headers.Prefer = prefer;
  }

  const response = await fetch(`${baseUrl}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const msg =
      typeof data === 'object' && data !== null
        ? data.message || data.error || JSON.stringify(data)
        : String(data || `HTTP ${response.status}`);
    throw new Error(msg);
  }

  return data;
}

function detectCategoryFromCode(code) {
  const cleaned = String(code || '').trim().toUpperCase();
  if (!cleaned) return null;

  if (cleaned.startsWith('PCRMY') || cleaned.startsWith('KOM')) return 'Komputer';
  if (cleaned.startsWith('MNRMY') || cleaned.startsWith('MON')) return 'Monitor';
  if (cleaned.startsWith('PRRMY') || cleaned.startsWith('PRT')) return 'Printer';
  if (cleaned.startsWith('SWRMY') || cleaned.startsWith('SWT')) return 'Switch';
  if (cleaned.startsWith('RTRMY') || cleaned.startsWith('RTR')) return 'Router';
  if (cleaned.startsWith('NVRRMY') || cleaned.startsWith('NVR')) return 'NVR';
  if (cleaned.startsWith('UPRMY') || cleaned.startsWith('UPS')) return 'UPS';
  if (
    cleaned.startsWith('RACKRMY') ||
    cleaned.startsWith('PNRMY') ||
    cleaned.startsWith('PNL')
  ) {
    return 'Panel';
  }
  if (cleaned.startsWith('LNRMY') || cleaned.startsWith('LNY')) return 'Lainnya';

  return null;
}

function normalizeCategory(rawCategory, code = '') {
  const trimmed = String(rawCategory || '').trim();
  const matched = ALLOWED_CATEGORIES.find(
    (c) => c.toLowerCase() === trimmed.toLowerCase()
  );
  if (matched) return matched;

  const detected = detectCategoryFromCode(code);
  if (detected) return detected;

  return 'Lainnya';
}

function normalizeStatus(rawStatus) {
  const trimmed = String(rawStatus || '').trim();
  if (trimmed === 'Sedang Diservice') return 'Service';
  if (trimmed === 'Barang Disposal') return 'Disposal';

  const matched = ALLOWED_STATUSES.find(
    (s) => s.toLowerCase() === trimmed.toLowerCase()
  );
  return matched || 'Normal';
}

function normalizeLoanType(rawLoanType) {
  const trimmed = String(rawLoanType || 'TETAP').trim().toUpperCase();
  if (trimmed === 'PINJAM') return 'PINJAMAN';
  return ALLOWED_LOAN_TYPES.includes(trimmed) ? trimmed : 'TETAP';
}

function ensureStringArray(val) {
  let source = val;
  if (typeof source === 'string' && source.trim()) {
    try {
      source = JSON.parse(source);
    } catch {
      source = source.split(',').map((s) => s.trim());
    }
  }
  if (!Array.isArray(source)) return [];

  return Array.from(
    new Set(
      source
        .map((item) =>
          item !== null && item !== undefined ? String(item).trim() : ''
        )
        .filter(Boolean)
    )
  );
}

function normalizeLogs(existingLogs, newLogs) {
  const base = Array.isArray(existingLogs) ? existingLogs : [];
  const additions = Array.isArray(newLogs)
    ? newLogs
        .filter((l) => l && l.summary)
        .map((l) => ({
          action_type: String(l.action_type || 'Log').trim(),
          summary: String(l.summary).trim(),
          created_at: l.created_at || new Date().toISOString()
        }))
    : [];

  return [...additions, ...base].slice(0, 100);
}

function normalizeUuidOrNull(rawVal) {
  if (rawVal === undefined || rawVal === null) return null;
  const trimmed = String(rawVal).trim();
  if (!trimmed) return null;
  return isValidUuid(trimmed) ? trimmed : null;
}

function normalizeDeviceRecord(raw, existingRecord = null, { isCreate = false } = {}) {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  const code = String(safeRaw.code ?? existingRecord?.code ?? '').trim();
  const category = normalizeCategory(
    safeRaw.category ?? existingRecord?.category,
    code
  );
  const status = normalizeStatus(safeRaw.status ?? existingRecord?.status);
  const loanType = normalizeLoanType(
    safeRaw.loan_type ?? existingRecord?.loan_type
  );
  const loanOrigin =
    loanType === 'TETAP'
      ? ''
      : String(safeRaw.loan_origin ?? existingRecord?.loan_origin ?? '').trim();

  const isPrimary = category === 'Komputer' || category === 'Panel';

  const rawMonitors =
    safeRaw.connected_monitors !== undefined
      ? safeRaw.connected_monitors
      : existingRecord?.connected_monitors;
  const rawPrinters =
    safeRaw.connected_printers !== undefined
      ? safeRaw.connected_printers
      : existingRecord?.connected_printers;
  const rawPanelDevices =
    safeRaw.panel_devices !== undefined
      ? safeRaw.panel_devices
      : existingRecord?.panel_devices;
  const rawManualItems =
    safeRaw.panel_manual_items !== undefined
      ? safeRaw.panel_manual_items
      : existingRecord?.panel_manual_items;

  const nextUpsId = isPrimary
    ? safeRaw.ups_id !== undefined
      ? normalizeUuidOrNull(safeRaw.ups_id)
      : normalizeUuidOrNull(existingRecord?.ups_id)
    : null;

  const record = {
    code,
    name: String(safeRaw.name ?? existingRecord?.name ?? '').trim(),
    category,
    status,
    loan_type: loanType,
    loan_origin: loanOrigin,
    location: String(safeRaw.location ?? existingRecord?.location ?? '').trim(),
    pic: String(safeRaw.pic ?? existingRecord?.pic ?? '').trim(),
    notes: String(safeRaw.notes ?? existingRecord?.notes ?? '').trim(),
    connected_monitors:
      category === 'Komputer' ? ensureStringArray(rawMonitors) : [],
    connected_printers:
      category === 'Komputer' ? ensureStringArray(rawPrinters) : [],
    panel_devices:
      category === 'Panel' ? ensureStringArray(rawPanelDevices) : [],
    panel_manual_items:
      category === 'Panel' ? ensureStringArray(rawManualItems) : [],
    ups_status: isPrimary
      ? String(safeRaw.ups_status ?? existingRecord?.ups_status ?? '').trim()
      : '',
    ups_id: nextUpsId,
    history_logs: normalizeLogs(
      existingRecord?.history_logs ?? safeRaw.history_logs,
      safeRaw.new_logs
    ),
    updated_at: new Date().toISOString()
  };

  const candidateId =
    safeRaw.id !== undefined && safeRaw.id !== null && String(safeRaw.id).trim() !== ''
      ? String(safeRaw.id).trim()
      : existingRecord?.id !== undefined && existingRecord?.id !== null
        ? String(existingRecord.id).trim()
        : '';

  if (isValidUuid(candidateId)) {
    record.id = candidateId;
  }

  if (isCreate && !existingRecord?.created_at) {
    record.created_at = safeRaw.created_at || new Date().toISOString();
  }

  return record;
}

async function fetchAllDevicesFromDb() {
  const rows = await supabaseRequest('devices?select=*');
  return (Array.isArray(rows) ? rows : []).map((d) => ({
    ...d,
    id: d.id !== undefined && d.id !== null ? String(d.id) : '',
    category: normalizeCategory(d.category, d.code),
    status: normalizeStatus(d.status),
    loan_type: normalizeLoanType(d.loan_type),
    connected_monitors: ensureStringArray(d.connected_monitors),
    connected_printers: ensureStringArray(d.connected_printers),
    panel_devices: ensureStringArray(d.panel_devices),
    panel_manual_items: ensureStringArray(d.panel_manual_items),
    ups_id: normalizeUuidOrNull(d.ups_id),
    history_logs: Array.isArray(d.history_logs) ? d.history_logs : []
  }));
}

async function cleanupRelationsForDeletedId(deletedId) {
  const targetId = String(deletedId || '').trim();
  if (!isValidUuid(targetId)) return;
  const all = await fetchAllDevicesFromDb();

  for (const item of all) {
    if (String(item.id) === targetId) continue;

    let changed = false;
    const nextMonitors = (item.connected_monitors || []).filter(
      (id) => String(id) !== targetId
    );
    const nextPrinters = (item.connected_printers || []).filter(
      (id) => String(id) !== targetId
    );
    const nextPanelDevices = (item.panel_devices || []).filter(
      (id) => String(id) !== targetId
    );
    let nextUpsId = normalizeUuidOrNull(item.ups_id);

    if (nextMonitors.length !== (item.connected_monitors || []).length) {
      changed = true;
    }
    if (nextPrinters.length !== (item.connected_printers || []).length) {
      changed = true;
    }
    if (nextPanelDevices.length !== (item.panel_devices || []).length) {
      changed = true;
    }
    if (nextUpsId === targetId) {
      nextUpsId = null;
      changed = true;
    }

    if (changed) {
      await supabaseRequest(
        `devices?id=eq.${encodeURIComponent(item.id)}`,
        {
          method: 'PATCH',
          body: {
            connected_monitors: nextMonitors,
            connected_printers: nextPrinters,
            panel_devices: nextPanelDevices,
            ups_id: nextUpsId,
            updated_at: new Date().toISOString()
          }
        }
      );
    }
  }
}

async function parseRequestBody(req) {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const rawStr = Buffer.concat(chunks).toString('utf8').trim();
  return rawStr ? JSON.parse(rawStr) : {};
}

export default async function handler(req, res) {
  try {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    if (req.method === 'GET') {
      const devices = await fetchAllDevicesFromDb();
      return res.status(200).json({ ok: true, devices });
    }

    if (req.method === 'POST') {
      const body = await parseRequestBody(req);

      if (body.action === 'restore' && Array.isArray(body.devices)) {
        const normalizedList = body.devices.map((item) =>
          normalizeDeviceRecord(item, null, { isCreate: true })
        );

        await supabaseRequest('devices?id=not.is.null', {
          method: 'DELETE'
        });

        if (normalizedList.length > 0) {
          await supabaseRequest('devices', {
            method: 'POST',
            body: normalizedList,
            prefer: 'return=representation'
          });
        }

        return res.status(200).json({
          ok: true,
          count: normalizedList.length
        });
      }

      if (!body.name || !body.location) {
        return res.status(400).json({
          ok: false,
          error: 'Nama perangkat dan lokasi wajib diisi.'
        });
      }

      const record = normalizeDeviceRecord(body, null, { isCreate: true });
      const inserted = await supabaseRequest('devices', {
        method: 'POST',
        body: record,
        prefer: 'return=representation'
      });

      const createdDevice = Array.isArray(inserted) ? inserted[0] : inserted;
      return res.status(201).json({
        ok: true,
        device: createdDevice
      });
    }

    if (req.method === 'PUT') {
      const body = await parseRequestBody(req);
      const id = String(body.id || '').trim();

      if (!id || !isValidUuid(id)) {
        return res.status(400).json({
          ok: false,
          error: 'ID perangkat (UUID) wajib disertakan dan valid untuk pembaruan.'
        });
      }

      const existingRows = await supabaseRequest(
        `devices?id=eq.${encodeURIComponent(id)}&select=*`
      );
      const existing =
        Array.isArray(existingRows) && existingRows.length > 0
          ? existingRows[0]
          : null;

      if (!existing) {
        return res.status(404).json({
          ok: false,
          error: 'Perangkat tidak ditemukan di database.'
        });
      }

      const updatedRecord = normalizeDeviceRecord(body, existing, { isCreate: false });
      delete updatedRecord.id;

      const updatedRows = await supabaseRequest(
        `devices?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: updatedRecord,
          prefer: 'return=representation'
        }
      );

      const updatedDevice = Array.isArray(updatedRows)
        ? updatedRows[0]
        : updatedRows;

      return res.status(200).json({
        ok: true,
        device: updatedDevice
      });
    }

    if (req.method === 'DELETE') {
      const urlObj = new URL(req.url || '/', 'http://localhost');
      const id = String(
        urlObj.searchParams.get('id') || req.query?.id || ''
      ).trim();

      if (!id || !isValidUuid(id)) {
        return res.status(400).json({
          ok: false,
          error: 'Parameter id (UUID) wajib disertakan dan valid.'
        });
      }

      await supabaseRequest(`devices?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE'
      });

      await cleanupRelationsForDeletedId(id);

      return res.status(200).json({ ok: true, id });
    }

    return res.status(405).json({
      ok: false,
      error: `Method ${req.method} tidak diizinkan.`
    });
  } catch (err) {
    try {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Terjadi kesalahan pada server.'
      });
    } catch {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: 'Internal server error' }));
    }
  }
}
