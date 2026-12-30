import { createClient } from '@supabase/supabase-js';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

function makeNameSlug(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function cleanUsernameInput(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '');
}

function normalizeUnit(unit) {
  let u = String(unit || '').trim().toLowerCase();
  if (u.includes('keuangan umum')) {
    u = u.replace('keuangan umum', 'keuangan, umum dan logistik');
  }
  return u;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Hanya POST yang diizinkan' });

  try {
    const payload = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { action, loginId, password } = payload;
    const aktorLogin = payload.aktorLogin || loginId;
    const targetSheet = payload.targetSheet || aktorLogin;

    // PENDAFTARAN AKUN MUDAH TANPA VERIFIKASI (ANTI DUPLIKAT USERNAME)
    if (action === 'register') {
      const cleanNama = String(payload.nama || '').trim();
      const cleanUsername = cleanUsernameInput(payload.username);
      const cleanPass = String(payload.password || '');

      if (!cleanNama || !cleanUsername || !cleanPass) {
        return res.json({ error: "Nama Lengkap, Username (huruf/angka), dan Kode Akses wajib diisi." });
      }
      if (cleanUsername.length < 3) {
        return res.json({ error: "Username minimal 3 karakter (hanya huruf, angka, titik, atau strip)." });
      }
      if (cleanPass.length < 4) {
        return res.json({ error: "Kode Akses minimal 4 karakter." });
      }

      const { data: existingUsers } = await supabase
        .from('users')
        .select('sheet_name, username')
        .or(`sheet_name.ilike.${cleanUsername},username.ilike.${cleanUsername}`);

      if (existingUsers && existingUsers.length > 0) {
        return res.json({ error: "Username sudah terdaftar! Silakan gunakan username lain atau masuk melalui tab Masuk." });
      }

      const autoRole = (cleanUsername === 'superadmin') ? 'Super Admin' : 'User';
      const { data: newUser, error: insertErr } = await supabase
        .from('users')
        .insert([{
          sheet_name: cleanUsername,
          username: cleanUsername,
          nama: cleanNama,
          password: cleanPass,
          role: autoRole,
          jabatan: ''
        }])
        .select()
        .single();

      if (insertErr) {
        return res.json({ error: "Gagal mendaftarkan akun: " + insertErr.message });
      }

      return res.json({ ok: true, message: "Pendaftaran berhasil", sheetName: newUser.sheet_name });
    }

    // LOGIN (CASE-INSENSITIVE & TIDAK OTOMATIS MEMBUAT USER BARU)
    if (action === 'login') {
      const cleanId = cleanUsernameInput(loginId);
      if (!cleanId || !password) {
        return res.json({ error: "Username dan Kode Akses wajib diisi." });
      }

      const { data: matchedUsers } = await supabase
        .from('users')
        .select('*')
        .or(`sheet_name.ilike.${cleanId},username.ilike.${cleanId}`);

      if (!matchedUsers || matchedUsers.length === 0) {
        return res.json({ error: "Username tidak ditemukan. Silakan daftar terlebih dahulu di tab Daftar Akun." });
      }

      const user = matchedUsers.find(u => u.password === password);
      if (!user) {
        return res.json({ error: "Kode Akses (Password) salah. Periksa kembali password Anda." });
      }

      return res.json({ ok: true, message: "Login berhasil", sheetName: user.sheet_name });
    }

    // PREVIEW LKH PUBLIK TANPA LOGIN
    if (action === 'getPublicLkh') {
      const { sheet, slug, token } = payload;
      if (!sheet && !slug) return res.json({ error: "Parameter link tidak valid." });

      let user = null;

      if (sheet) {
        const { data } = await supabase
          .from('users')
          .select('*')
          .ilike('sheet_name', String(sheet).trim())
          .limit(1)
          .single();
        user = data;
      } else if (slug) {
        const cleanSlug = makeNameSlug(slug);
        const { data: allUsers } = await supabase.from('users').select('*');
        if (allUsers && allUsers.length > 0) {
          user = allUsers.find(u =>
            makeNameSlug(u.nama) === cleanSlug ||
            makeNameSlug(u.username) === cleanSlug ||
            makeNameSlug(u.sheet_name) === cleanSlug ||
            String(u.sheet_name || '').toLowerCase() === cleanSlug
          );
        }
      }

      if (!user) return res.json({ error: "Data LKH tidak ditemukan." });

      const expectedToken = Buffer.from(`PUBLIC_OK_${user.sheet_name}`).toString('base64').replace(/=/g, '');
      const isAllowed = (user.is_public === true) || (user.is_public === undefined && token === expectedToken);

      if (!isAllowed) {
        return res.json({ error: "Akses publik untuk LKH ini belum diaktifkan atau telah ditutup oleh pemiliknya." });
      }

      const { data: dbRows } = await supabase
        .from('lhk_data')
        .select('*')
        .eq('sheet_name', user.sheet_name)
        .order('sort_order', { ascending: true });

      const profile = {
        nama: user?.nama || '', nip: user?.nip || '', jabatan: user?.jabatan || '', unitKerja: user?.unit_kerja || '',
        bulanLaporan: user?.bulan_laporan || 'Oktober 2026', username: user?.username || user.sheet_name,
        atasanTitle: user?.atasan_title || '', atasanName: user?.atasan_name || '', atasanNip: user?.atasan_nip || '',
        ttdBase64: user?.ttd_base64 || '', ttdAtasanBase64: user?.ttd_atasan_base64 || '',
        uiMeta: user?.ui_meta || null
      };

      return res.json({ ok: true, profile, rows: dbRows || [] });
    }

    // MENGUBAH STATUS PERSETUJUAN AKSES LINK PUBLIK
    if (action === 'setPublicShare') {
      const { isPublic } = payload;
      const token = Buffer.from(`PUBLIC_OK_${targetSheet}`).toString('base64').replace(/=/g, '');
      const { error } = await supabase.from('users').update({ is_public: Boolean(isPublic) }).eq('sheet_name', targetSheet);
      return res.json({ ok: true, isPublic: Boolean(isPublic), token, dbWarning: error ? error.message : null });
    }

    // SIMPAN METADATA UI (BARIS GENERATE, SLOT TERHAPUS, MERGE 4 KOLOM)
    if (action === 'saveUiMeta') {
      const { uiMeta } = payload;
      const { error } = await supabase.from('users').update({ ui_meta: uiMeta }).eq('sheet_name', targetSheet);
      return res.json({ ok: true, dbWarning: error ? error.message : null });
    }

    if (action === 'getAtasanList') {
      const { data: atasan } = await supabase.from('users')
        .select('nama, username, nip, jabatan, ttd_base64')
        .or('jabatan.ilike.%kasubbag%,jabatan.ilike.%sekretaris%');
      return res.json({ ok: true, data: atasan || [] });
    }

    // DAFTAR BAWAHAN & REKAN SATU UNIT KERJA
    if (action === 'getBawahan') {
      const { data: me } = await supabase.from('users').select('*').eq('sheet_name', aktorLogin).single();
      const { data: allUsers } = await supabase.from('users').select('*');
      
      let bawahanList = [];
      const myRole = me?.role || 'User';
      const myJabatan = (me?.jabatan || '').toLowerCase();
      const myName = (me?.username || '').toLowerCase();
      const myUnitNorm = normalizeUnit(me?.unit_kerja);

      const isSuperAdmin = (myRole === 'Super Admin' || myName === 'superadmin');
      const isSekretaris = myJabatan.includes('sekretaris');
      const isKasubbag = myJabatan.includes('kasubbag');

      for (let u of (allUsers || [])) {
        if (u.sheet_name === aktorLogin) continue;
        let uUnitNorm = normalizeUnit(u.unit_kerja);
        let displayName = u.nama || u.username || u.sheet_name;
        
        if (isSuperAdmin || isSekretaris) {
          bawahanList.push({ sheet: u.sheet_name, name: displayName, role: u.role, unit: u.unit_kerja });
        } else if (isKasubbag) {
          let targetUnit = "";
          if (myJabatan.includes('keuangan') || myJabatan.includes('umum') || myJabatan.includes('logistik')) {
              targetUnit = "subbagian keuangan, umum dan logistik";
          } else if (myJabatan.includes('teknis') || myJabatan.includes('hukum')) {
              targetUnit = "subbagian teknis dan hukum";
          } else if (myJabatan.includes('rendatin')) {
              targetUnit = "subbagian rendatin";
          } else if (myJabatan.includes('parhubmas') || myJabatan.includes('sdm')) {
              targetUnit = "subbagian parhubmas dan sdm";
          }

          if ((targetUnit && uUnitNorm.includes(targetUnit)) || (myUnitNorm && uUnitNorm === myUnitNorm)) {
              bawahanList.push({ sheet: u.sheet_name, name: displayName, role: u.role, unit: u.unit_kerja });
          }
        } else if (myUnitNorm && uUnitNorm && uUnitNorm === myUnitNorm) {
          bawahanList.push({ sheet: u.sheet_name, name: displayName, role: u.role, unit: u.unit_kerja });
        }
      }

      return res.json({
        ok: true,
        bawahan: bawahanList,
        role: isSuperAdmin ? 'Super Admin' : ((isSekretaris || isKasubbag) ? 'Admin' : 'User')
      });
    }

    if (action === 'cekStatusLhk') {
        const { listBawahanSheets } = payload;
        if (!listBawahanSheets || listBawahanSheets.length === 0) return res.json({ ok: true, data: {} });
        
        const { data: usersData } = await supabase.from('users').select('sheet_name, status_upload').in('sheet_name', listBawahanSheets);
        
        let statusMap = {};
        if (usersData) { usersData.forEach(u => { statusMap[u.sheet_name] = u.status_upload; }); }
        return res.json({ ok: true, data: statusMap });
    }

    if (action === 'updateStatusUpload') {
        const { isUploaded } = payload;
        await supabase.from('users').update({ status_upload: isUploaded }).eq('sheet_name', targetSheet);
        return res.json({ ok: true });
    }

    if (action === 'initial') {
      const { data: user } = await supabase.from('users').select('*').eq('sheet_name', targetSheet).single();
      const { data: dbRows } = await supabase.from('lhk_data').select('*').eq('sheet_name', targetSheet).order('sort_order', { ascending: true });
      
      const token = Buffer.from(`PUBLIC_OK_${targetSheet}`).toString('base64').replace(/=/g, '');
      const profile = {
        sheetName: user?.sheet_name || targetSheet,
        nama: user?.nama || '', nip: user?.nip || '', jabatan: user?.jabatan || '', unitKerja: user?.unit_kerja || '',
        bulanLaporan: user?.bulan_laporan || 'Oktober 2026', username: user?.username || targetSheet,
        atasanTitle: user?.atasan_title || '', atasanName: user?.atasan_name || '', atasanNip: user?.atasan_nip || '',
        ttdBase64: user?.ttd_base64 || '', ttdAtasanBase64: user?.ttd_atasan_base64 || '',
        status_upload: user?.status_upload || false,
        is_public: user?.is_public || false,
        shareToken: token,
        uiMeta: user?.ui_meta || null
      };
      return res.json({ profile, rows: dbRows || [] });
    }

    // SIMPAN PROFIL (DENGAN CEK ANTI-DUPLIKAT USERNAME)
    if (action === 'saveProfile') {
      const { profile, ttdBase64, ttdAtasanBase64 } = payload;
      let unitKerjaBaru = profile.unitKerja;
      if(unitKerjaBaru && unitKerjaBaru.includes("Subbagian Keuangan Umum")) {
        unitKerjaBaru = unitKerjaBaru.replace("Subbagian Keuangan Umum", "Subbagian Keuangan, Umum dan Logistik");
      }

      const cleanUsername = cleanUsernameInput(profile.username || targetSheet);
      if (!cleanUsername || cleanUsername.length < 3) {
        return res.json({ error: "Username minimal 3 karakter (hanya huruf, angka, titik, atau strip)." });
      }

      const { data: dupUsers } = await supabase
        .from('users')
        .select('sheet_name, username')
        .neq('sheet_name', targetSheet)
        .or(`sheet_name.ilike.${cleanUsername},username.ilike.${cleanUsername}`);

      if (dupUsers && dupUsers.length > 0) {
        return res.json({ error: `Username "${cleanUsername}" sudah dipakai pengguna lain! Silakan pilih username berbeda.` });
      }

      let updateData = {
        nama: profile.nama, nip: profile.nip, jabatan: profile.jabatan,
        atasan_title: profile.atasanTitle, atasan_name: profile.atasanName,
        atasan_nip: profile.atasanNip, username: cleanUsername, 
        unit_kerja: unitKerjaBaru, bulan_laporan: profile.bulanLaporan
      };
      
      if (profile.password) updateData.password = profile.password;
      if (ttdBase64 !== undefined) updateData.ttd_base64 = ttdBase64;
      if (ttdAtasanBase64 !== undefined) updateData.ttd_atasan_base64 = ttdAtasanBase64;

      const { data: currUser } = await supabase.from('users').select('role').eq('sheet_name', targetSheet).single();
      if (currUser && currUser.role !== 'Super Admin') {
        const j = String(profile.jabatan || '').toLowerCase();
        if (cleanUsername === 'superadmin') updateData.role = 'Super Admin';
        else updateData.role = (j.includes('sekretaris') || j.includes('kasubbag')) ? 'Admin' : 'User';
      }

      await supabase.from('users').update(updateData).eq('sheet_name', targetSheet);
      return res.json({ ok: true });
    }

    // SIMPAN BARIS (MEMPERTAHANKAN NOMOR ASLI TANPA MENGGESER NOMOR YANG TERHAPUS)
    if (action === 'syncRows') {
      const { rows, isGenerateReset } = payload;
      
      const { error: delErr } = await supabase.from('lhk_data').delete().eq('sheet_name', targetSheet);
      if (delErr) throw new Error("Gagal membersihkan data lama: " + delErr.message);

      if (isGenerateReset) {
        await supabase.from('users').update({ status_upload: false }).eq('sheet_name', targetSheet);
      }

      if (rows && rows.length > 0) {
        const insertData = rows.map((r, i) => {
          const isParent = Boolean((r.nomor && String(r.nomor).trim() !== '') || (r.tanggal && String(r.tanggal).trim() !== ''));
          return {
            sheet_name: targetSheet,
            nomor: isParent ? String(r.nomor || '').trim() : '',
            tanggal: r.tanggal || '',
            pukul: r.pukul || '',
            uraian: r.uraian || '',
            jumlah: r.jumlah || '',
            link: r.link || '',
            keterangan: r.keterangan || '',
            sort_order: i + 1
          };
        });
        const { error: insErr } = await supabase.from('lhk_data').insert(insertData);
        if (insErr) throw new Error("Gagal menyimpan baris baru: " + insErr.message);
      }
      return res.json({ ok: true });
    }

    return res.json({ error: "Aksi tidak dikenali." });
  } catch (err) { return res.status(500).json({ error: err.message || String(err) }); }
}
