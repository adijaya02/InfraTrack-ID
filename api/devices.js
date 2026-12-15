const { supabase } = require('./lib/supabase');

const VALID_CATEGORIES = ['Komputer', 'Monitor', 'Printer', 'UPS', 'Panel', 'Switch', 'Lainnya'];
const VALID_STATUSES = ['Normal', 'Standby', 'Service', 'Rusak', 'Disposal'];
const VALID_LOAN_TYPES = ['TETAP', 'SPARE', 'PINJAMAN'];

function uniqueStrings(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || '').trim()).filter(Boolean))];
}

function buildDevicePayload(body) {
  const category = VALID_CATEGORIES.includes(body.category) ? body.category : 'Lainnya';
  const status = VALID_STATUSES.includes(body.status) ? body.status : 'Normal';
  const loanType = VALID_LOAN_TYPES.includes(body.loan_type) ? body.loan_type : 'TETAP';
  const isUpsHost = category === 'Komputer' || category === 'Panel';
  const rawCode = String(body.code || '').trim().toUpperCase();

  return {
    code: rawCode && rawCode !== '-' ? rawCode : null,
    name: String(body.name || '').trim(),
    category,
    location: String(body.location || '').trim(),
    pic: String(body.pic || '').trim(),
    status,
    loan_type: loanType,
    loan_origin: loanType === 'TETAP' ? '' : String(body.loan_origin || '').trim(),
    ups_status: isUpsHost ? String(body.ups_status || '').trim() : '',
    ups_id: isUpsHost && body.ups_id ? String(body.ups_id).trim() : null,
    notes: String(body.notes || '').trim()
  };
}

function normalizeIncomingLogs(rawLogs) {
  if (!Array.isArray(rawLogs)) return [];
  return rawLogs
    .map((entry) => ({
      action_type: String(entry?.action_type || 'Log').trim(),
      summary: String(entry?.summary || '').trim(),
      created_at: entry?.created_at || new Date().toISOString()
    }))
    .filter((entry) => entry.summary);
}

async function appendDeviceLogs(deviceId, entries) {
  const clean = normalizeIncomingLogs(entries);
  if (!deviceId || clean.length === 0) return;

  const rows = clean.map((entry) => ({
    device_id: deviceId,
    action_type: entry.action_type,
    summary: entry.summary,
    created_at: entry.created_at
  }));

  const { error } = await supabase.from('device_logs').insert(rows);
  if (error) throw error;
}

async function syncDeviceRelations(deviceId, category, rawBody) {
  await supabase.from('computer_peripherals').delete().eq('computer_id', deviceId);
  await supabase.from('panel_items').delete().eq('panel_id', deviceId);

  if (category === 'Komputer') {
    const monitorIds = uniqueStrings(rawBody.connected_monitors).filter((id) => id !== deviceId);
    const printerIds = uniqueStrings(rawBody.connected_printers).filter((id) => id !== deviceId);

    const peripheralRows = [
      ...monitorIds.map((peripheralId) => ({
        computer_id: deviceId,
        peripheral_id: peripheralId,
        relation_type: 'Monitor'
      })),
      ...printerIds.map((peripheralId) => ({
        computer_id: deviceId,
        peripheral_id: peripheralId,
        relation_type: 'Printer'
      }))
    ];

    if (peripheralRows.length > 0) {
      const { error } = await supabase.from('computer_peripherals').insert(peripheralRows);
      if (error) throw error;
    }
  }

  if (category === 'Panel') {
    const innerDeviceIds = uniqueStrings(rawBody.panel_devices).filter((id) => id !== deviceId);
    const manualItems = uniqueStrings(rawBody.panel_manual_items);

    const panelRows = [
      ...innerDeviceIds.map((innerId) => ({
        panel_id: deviceId,
        device_id: innerId,
        manual_item_name: null
      })),
      ...manualItems.map((itemName) => ({
        panel_id: deviceId,
        device_id: null,
        manual_item_name: itemName
      }))
    ];

    if (panelRows.length > 0) {
      const { error } = await supabase.from('panel_items').insert(panelRows);
      if (error) throw error;
    }
  }
}

async function fetchAllHydratedDevices() {
  const [devRes, periphRes, panelRes, logsRes] = await Promise.all([
    supabase.from('devices').select('*').order('code', { ascending: true }),
    supabase.from('computer_peripherals').select('computer_id, peripheral_id, relation_type'),
    supabase.from('panel_items').select('panel_id, device_id, manual_item_name'),
    supabase.from('device_logs').select('id, device_id, action_type, summary, created_at').order('created_at', { ascending: false })
  ]);

  if (devRes.error) throw devRes.error;
  if (periphRes.error) throw periphRes.error;
  if (panelRes.error) throw panelRes.error;

  const logsData = logsRes.error ? [] : logsRes.data || [];
  const devices = devRes.data || [];
  const peripherals = periphRes.data || [];
  const panelItems = panelRes.data || [];

  return devices.map((dev) => {
    const devPeripherals = peripherals.filter((p) => p.computer_id === dev.id);
    const devPanelItems = panelItems.filter((item) => item.panel_id === dev.id);
    const devLogs = logsData.filter((l) => l.device_id === dev.id);

    return {
      ...dev,
      code: dev.code || '',
      loan_type: VALID_LOAN_TYPES.includes(dev.loan_type) ? dev.loan_type : 'TETAP',
      loan_origin: dev.loan_origin || '',
      connected_monitors: devPeripherals
        .filter((p) => p.relation_type === 'Monitor')
        .map((p) => p.peripheral_id),
      connected_printers: devPeripherals
        .filter((p) => p.relation_type === 'Printer')
        .map((p) => p.peripheral_id),
      panel_devices: devPanelItems
        .filter((item) => item.device_id !== null)
        .map((item) => item.device_id),
      panel_manual_items: devPanelItems
        .filter((item) => item.manual_item_name !== null)
        .map((item) => item.manual_item_name),
      history_logs: devLogs
    };
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');

  try {
    if (req.method === 'GET') {
      const devices = await fetchAllHydratedDevices();
      return res.status(200).json({ ok: true, devices });
    }

    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};

      // Mode Restore JSON
      if (body.action === 'restore' && Array.isArray(body.devices)) {
        await supabase.from('device_logs').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await supabase.from('computer_peripherals').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await supabase.from('panel_items').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await supabase.from('devices').delete().neq('id', '00000000-0000-0000-0000-000000000000');

        const idMap = new Map();

        for (const item of body.devices) {
          const payload = buildDevicePayload(item);
          if (!payload.name || !payload.location) continue;
          payload.ups_id = null;

          const { data: inserted, error } = await supabase
            .from('devices')
            .insert([payload])
            .select()
            .single();

          if (error) throw error;
          if (item.id) idMap.set(item.id, inserted.id);
        }

        for (const item of body.devices) {
          const newId = idMap.get(item.id);
          if (!newId) continue;

          if (item.ups_id && idMap.has(item.ups_id)) {
            await supabase
              .from('devices')
              .update({ ups_id: idMap.get(item.ups_id), ups_status: item.ups_status || '' })
              .eq('id', newId);
          }

          await syncDeviceRelations(newId, item.category, {
            connected_monitors: (item.connected_monitors || []).map((oldId) => idMap.get(oldId)).filter(Boolean),
            connected_printers: (item.connected_printers || []).map((oldId) => idMap.get(oldId)).filter(Boolean),
            panel_devices: (item.panel_devices || []).map((oldId) => idMap.get(oldId)).filter(Boolean),
            panel_manual_items: item.panel_manual_items || []
          });

          if (Array.isArray(item.history_logs) && item.history_logs.length > 0) {
            await appendDeviceLogs(newId, item.history_logs);
          }
        }

        return res.status(200).json({ ok: true, count: idMap.size });
      }

      // Mode Tambah 1 Perangkat Baru
      const payload = buildDevicePayload(body);
      if (!payload.name || !payload.location) {
        return res.status(400).json({ ok: false, error: 'Nama dan lokasi perangkat wajib diisi.' });
      }

      const { data: created, error } = await supabase
        .from('devices')
        .insert([payload])
        .select()
        .single();

      if (error) {
        if (error.code === '23505') {
          return res.status(409).json({ ok: false, error: `Kode perangkat "${payload.code}" sudah terdaftar.` });
        }
        if (error.code === '23502') {
          return res.status(400).json({
            ok: false,
            error: 'Kolom code di database masih wajib diisi. Jalankan SQL: ALTER TABLE devices ALTER COLUMN code DROP NOT NULL;'
          });
        }
        throw error;
      }

      await syncDeviceRelations(created.id, created.category, body);

      const initialLogs = Array.isArray(body.new_logs) && body.new_logs.length > 0
        ? body.new_logs
        : [
            {
              action_type: 'Terdaftar',
              summary: `Perangkat ditambahkan di ${payload.location} (PIC: ${payload.pic || '-'}, Status: ${payload.status})`
            }
          ];
      await appendDeviceLogs(created.id, initialLogs);

      return res.status(201).json({ ok: true, device: created });
    }

    if (req.method === 'PUT') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      if (!body.id) {
        return res.status(400).json({ ok: false, error: 'ID perangkat wajib disertakan untuk edit.' });
      }

      const payload = buildDevicePayload(body);
      if (!payload.name || !payload.location) {
        return res.status(400).json({ ok: false, error: 'Nama dan lokasi perangkat wajib diisi.' });
      }

      const { data: updated, error } = await supabase
        .from('devices')
        .update(payload)
        .eq('id', body.id)
        .select()
        .single();

      if (error) {
        if (error.code === '23505') {
          return res.status(409).json({ ok: false, error: `Kode perangkat "${payload.code}" sudah digunakan perangkat lain.` });
        }
        if (error.code === '23502') {
          return res.status(400).json({
            ok: false,
            error: 'Kolom code di database masih wajib diisi. Jalankan SQL: ALTER TABLE devices ALTER COLUMN code DROP NOT NULL;'
          });
        }
        throw error;
      }

      await syncDeviceRelations(updated.id, updated.category, body);

      if (Array.isArray(body.new_logs) && body.new_logs.length > 0) {
        await appendDeviceLogs(updated.id, body.new_logs);
      }

      return res.status(200).json({ ok: true, device: updated });
    }

    if (req.method === 'DELETE') {
      const id = req.query.id || (req.body && req.body.id);
      if (!id) {
        return res.status(400).json({ ok: false, error: 'Parameter id wajib disertakan.' });
      }

      await supabase
        .from('devices')
        .update({ ups_id: null, ups_status: 'Belum Isi UPS' })
        .eq('ups_id', id)
        .eq('category', 'Komputer');

      await supabase
        .from('devices')
        .update({ ups_id: null, ups_status: 'Belum Ada UPS' })
        .eq('ups_id', id)
        .eq('category', 'Panel');

      const { error } = await supabase.from('devices').delete().eq('id', id);
      if (error) throw error;

      return res.status(200).json({ ok: true, deletedId: id });
    }

    res.setHeader('Allow', ['GET', 'POST', 'PUT', 'DELETE']);
    return res.status(405).json({ ok: false, error: `Method ${req.method} tidak diizinkan.` });
  } catch (err) {
    console.error('API /api/devices error:', err);
    return res.status(500).json({
      ok: false,
      error: err.message || 'Terjadi kesalahan pada server backend.'
    });
  }
};
