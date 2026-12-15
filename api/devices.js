const { supabase } = require('./lib/supabase');

const VALID_CATEGORIES = ['Komputer', 'Monitor', 'Printer', 'UPS', 'Panel', 'Switch', 'Lainnya'];
const VALID_STATUSES = ['Normal', 'Standby', 'Service', 'Rusak', 'Disposal'];

function uniqueStrings(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || '').trim()).filter(Boolean))];
}

function buildDevicePayload(body) {
  const category = VALID_CATEGORIES.includes(body.category) ? body.category : 'Lainnya';
  const status = VALID_STATUSES.includes(body.status) ? body.status : 'Normal';
  const isUpsHost = category === 'Komputer' || category === 'Panel';
  const rawCode = String(body.code || '').trim().toUpperCase();

  return {
    code: rawCode && rawCode !== '-' ? rawCode : null,
    name: String(body.name || '').trim(),
    category,
    location: String(body.location || '').trim(),
    pic: String(body.pic || '').trim(),
    status,
    ups_status: isUpsHost ? String(body.ups_status || '').trim() : '',
    ups_id: isUpsHost && body.ups_id ? String(body.ups_id).trim() : null,
    notes: String(body.notes || '').trim()
  };
}

async function syncDeviceRelations(deviceId, category, rawBody) {
  // Bersihkan relasi lama milik deviceId ini
  await supabase.from('computer_peripherals').delete().eq('computer_id', deviceId);
  await supabase.from('panel_items').delete().eq('panel_id', deviceId);

  // Simpan relasi Monitor & Printer jika kategori = Komputer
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

  // Simpan isi perangkat (Switch, Komputer, UPS, dll.) & komponen manual jika kategori = Panel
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
  const [devRes, periphRes, panelRes] = await Promise.all([
    supabase.from('devices').select('*').order('code', { ascending: true }),
    supabase.from('computer_peripherals').select('computer_id, peripheral_id, relation_type'),
    supabase.from('panel_items').select('panel_id, device_id, manual_item_name')
  ]);

  if (devRes.error) throw devRes.error;
  if (periphRes.error) throw periphRes.error;
  if (panelRes.error) throw panelRes.error;

  const devices = devRes.data || [];
  const peripherals = periphRes.data || [];
  const panelItems = panelRes.data || [];

  return devices.map((dev) => {
    const devPeripherals = peripherals.filter((p) => p.computer_id === dev.id);
    const devPanelItems = panelItems.filter((item) => item.panel_id === dev.id);

    return {
      ...dev,
      code: dev.code || '',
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
        .map((item) => item.manual_item_name)
    };
  });
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');

  try {
    // 1. GET: Ambil semua perangkat beserta relasinya
    if (req.method === 'GET') {
      const devices = await fetchAllHydratedDevices();
      return res.status(200).json({ ok: true, devices });
    }

    // 2. POST: Tambah perangkat baru atau Restore dari Backup JSON
    if (req.method === 'POST') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};

      // Mode Restore JSON
      if (body.action === 'restore' && Array.isArray(body.devices)) {
        await supabase.from('computer_peripherals').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await supabase.from('panel_items').delete().neq('id', '00000000-0000-0000-0000-000000000000');
        await supabase.from('devices').delete().neq('id', '00000000-0000-0000-0000-000000000000');

        const idMap = new Map();

        // Tahap A: Insert semua perangkat tanpa relasi dulu agar UUID baru terbentuk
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

        // Tahap B: Hubungkan kembali ups_id, monitor/printer, dan isi panel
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
      return res.status(201).json({ ok: true, device: created });
    }

    // 3. PUT: Perbarui data perangkat & relasinya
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
      return res.status(200).json({ ok: true, device: updated });
    }

    // 4. DELETE: Hapus perangkat
    if (req.method === 'DELETE') {
      const id = req.query.id || (req.body && req.body.id);
      if (!id) {
        return res.status(400).json({ ok: false, error: 'Parameter id wajib disertakan.' });
      }

      // Reset status UPS pada Komputer/Panel jika unit UPS yang terhubung dihapus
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
