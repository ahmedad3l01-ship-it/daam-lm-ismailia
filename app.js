/* =========================================================
   دعم صناع الحياة — إسماعيلية | Core Application Logic
   Pure JS • Offline-First • iOS Safari PWA Friendly
   ========================================================= */

(() => {
  'use strict';

  const STORAGE_KEY = 'daam_lm_ismailia_v1';
  const IDB_NAME = 'daam_lm_media_v1';
  const IDB_STORE = 'attachments';

  // ---------------- Default Seed Data ----------------
  const DEFAULT_TEMPLATES = [
    {
      id: 'tpl-support',
      name: 'رسالة اطمئنان ودعم ❤️',
      text: 'أهلاً يا {الاسم_الأول} ❤️\nيارب تكون بخير وبأحسن حال دايماً 🌟\nحبينا نطمن عليك من ملف الدعم والتواصل في صناع الحياة إسماعيلية، ولو محتاج أي حاجة أو في أي استفسار إحنا دايماً معاك وفي ضهرك 🤍'
    },
    {
      id: 'tpl-event',
      name: 'تذكير باجتماع / إيفنت 📅',
      text: 'أهلاً يا {الاسم_الأول} 🌟\nبنفكرك إن ميعادنا قريب بإذن الله، ومهم جداً وجودك معانا عشان تكمّل الفرحة 🙌\nلو عندك أي ظروف أو استفسار ابعتلنا هنا وهنساعدك فوراً.\n#صناع_الحياة_إسماعيلية'
    },
    {
      id: 'tpl-welcome',
      name: 'ترحيب بمتطوع جديد 🎉',
      text: 'أهلاً بيك وسط عيلة صناع الحياة إسماعيلية يا {الاسم_الأول} 🎉\nفرحانين جداً بانضمامك لينا وإن شاء الله تكون رحلة مليانة خير وتأثير.\nأنا من ملف الدعم والتواصل، وتقدر تبعتلي في أي وقت لو احتجت أي مساعدة 🤍'
    }
  ];

  function makeInitialState() {
    const firstListId = uid('list');
    return {
      activeTab: 'send',
      activeListId: firstListId,
      filter: 'pending',
      search: '',
      message: DEFAULT_TEMPLATES[0].text,
      templates: DEFAULT_TEMPLATES.map((t) => ({ ...t })),
      settings: {
        waMode: 'wame', // 'wame' | 'app'
        countryCode: '20',
        autoMarkSent: true
      },
      lists: [
        {
          id: firstListId,
          name: 'دفعة اليوم',
          createdAt: Date.now(),
          contacts: []
        }
      ]
    };
  }

  // ---------------- Runtime State ----------------
  let state = loadState();
  let attachedImage = null; // { blob, url, name, size, mime }
  let parsedPreview = []; // [{ raw, name, phone, displayPhone, note, status: 'ok'|'dup'|'bad', reason? }]
  let lastWorkbook = null; // SheetJS workbook for switching sheets
  let lastOpened = null; // { listId, contactId, name, prevStatus, prevSentAt, at }
  let undoTimer = null;

  // ---------------- Utility Helpers ----------------
  function uid(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatTimeShort(ts) {
    if (!ts) return '';
    try {
      return new Date(ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function getInitial(name) {
    const clean = String(name || '').trim();
    if (!clean) return '؟';
    return clean.charAt(0);
  }

  function getFirstName(name) {
    const clean = String(name || '').trim();
    if (!clean) return 'صديقنا';
    if (/^متطوع(\s+\d+)?$/.test(clean)) return 'صديقنا';
    return clean.split(/\s+/)[0];
  }

  // Convert Arabic-Indic & Persian digits to Western digits + strip invisible bidi marks
  function normalizeTextDigits(str) {
    return String(str ?? '')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
  }

  function normalizeCountryCode(cc) {
    const digits = normalizeTextDigits(cc || '20').replace(/\D/g, '');
    return digits || '20';
  }

  /**
   * Smart Egyptian + International phone normalizer.
   * Returns { e164: '201012345678', display: '010 1234 5678', valid: true } or null.
   */
  function normalizePhone(rawPhone, defaultCC = '20') {
    const cc = normalizeCountryCode(defaultCC);
    const cleaned = normalizeTextDigits(rawPhone).trim();
    if (!cleaned) return null;

    const hasPlus = cleaned.startsWith('+');
    let digits = cleaned.replace(/\D/g, '');
    if (!digits || digits.length < 7) return null;

    // Strip international 00 prefix
    let explicitIntl = hasPlus;
    if (digits.startsWith('00')) {
      digits = digits.slice(2);
      explicitIntl = true;
    }

    // Handle Excel scientific notation safeguard upstream; here fix common Egyptian cases
    if (cc === '20') {
      // Typo: 2001012345678 (extra 0 after country code)
      if (/^2001[0125]\d{8}$/.test(digits)) {
        digits = '20' + digits.slice(3);
      }
      // Already full Egyptian intl: 201012345678
      else if (/^201[0125]\d{8}$/.test(digits)) {
        // valid as-is
      }
      // Local Egyptian with leading 0: 01012345678
      else if (/^01[0125]\d{8}$/.test(digits)) {
        digits = '20' + digits.slice(1);
      }
      // Excel dropped leading 0: 1012345678
      else if (/^1[0125]\d{8}$/.test(digits)) {
        digits = '20' + digits;
      }
      // Other explicit international numbers (e.g., +966..., +971...)
      else if (explicitIntl && digits.length >= 9 && digits.length <= 15) {
        // keep as-is
      }
      // Generic 10-15 digits
      else if (!explicitIntl && digits.startsWith('0') && digits.length >= 10 && digits.length <= 12) {
        return { e164: cc + digits.slice(1), display: digits, valid: false, reason: 'تأكد من الرقم المصري' };
      } else {
        return null;
      }
    } else {
      if (!explicitIntl && digits.startsWith('0')) {
        digits = cc + digits.slice(1);
      } else if (!explicitIntl && !digits.startsWith(cc) && digits.length <= 10) {
        digits = cc + digits;
      }
      if (digits.length < 9 || digits.length > 15) return null;
    }

    return {
      e164: digits,
      display: formatDisplayPhone(digits, cc),
      valid: true
    };
  }

  function formatDisplayPhone(e164, defaultCC = '20') {
    const d = String(e164 || '').replace(/\D/g, '');
    if (d.length === 12 && d.startsWith('201')) {
      const local = '0' + d.slice(2);
      return `${local.slice(0, 3)} ${local.slice(3, 7)} ${local.slice(7)}`;
    }
    if (defaultCC && d.startsWith(defaultCC) && d.length - defaultCC.length >= 9) {
      return '+' + d;
    }
    return '+' + d;
  }

  function isHeaderLine(text) {
    const low = normalizeTextDigits(text).toLowerCase().trim();
    const headerKeywords = /^(الاسم|إسم|اسم|الرقم|رقم|الموبايل|موبايل|تليفون|الهاتف|واتساب|واتس|name|full\s*name|phone|mobile|number|whatsapp|notes?|ملاحظة|اللجنة|م)\b/;
    return headerKeywords.test(low) && !/\d{7,}/.test(low);
  }

  function cleanContactName(raw) {
    let s = normalizeTextDigits(raw)
      // Remove common bullet markers & numbering like "1-", "1.", "•", "▪"
      .replace(/^[\s•▪▸➤►*\-–—_.:|/\\,؛]+/, '')
      .replace(/^\d+\s*[\-–—.)/]+\s*/, '')
      // Trim trailing separators
      .replace(/[\s\-–—_.:|/\\,؛•]+$/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return s;
  }

  /**
   * Smart parser for Excel pasted text, CSV/TSV, WhatsApp group messages, or plain numbers.
   */
  function parseRawTextToContacts(rawText) {
    const defaultCC = state.settings.countryCode || '20';
    const text = normalizeTextDigits(rawText).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const existingPhones = new Set(getActiveList().contacts.map((c) => c.phone));
    const seenInBatch = new Set();
    const results = [];
    let autoIdx = 1;

    for (const line of lines) {
      if (isHeaderLine(line)) continue;

      // Strategy 1: Tab / Semicolon / Comma / Pipe separated structured row
      const hasDelim = /[\t;|]/.test(line) || (line.includes(',') && line.split(',').length >= 2);
      if (hasDelim) {
        const delim = line.includes('\t') ? '\t' : line.includes(';') ? ';' : line.includes('|') ? '|' : ',';
        const cols = line.split(delim).map((c) => c.replace(/^["']|["']$/g, '').trim());
        const parsedRow = parseColumnsRow(cols, defaultCC, existingPhones, seenInBatch, () => `متطوع ${autoIdx++}`);
        if (parsedRow) {
          results.push(parsedRow);
          continue;
        }
      }

      // Strategy 2: Free-form line (from WhatsApp message or "Name - 010..." or "010... Name")
      const phoneRegex = /(?:\+|00)?\d[\d\s\-().]{6,}\d/g;
      const matches = [...line.matchAll(phoneRegex)];
      let foundValid = false;

      for (const m of matches) {
        const candidateRaw = m[0];
        const norm = normalizePhone(candidateRaw, defaultCC);
        if (!norm || !norm.valid) continue;

        foundValid = true;
        // Extract name from surrounding text
        const before = line.slice(0, m.index);
        const after = line.slice(m.index + candidateRaw.length);
        let name = cleanContactName(before);
        let note = cleanContactName(after);

        if (!name && note) {
          name = note;
          note = '';
        }
        // If "name" still looks like pure punctuation or too short
        if (!name || /^\d+$/.test(name)) {
          name = `متطوع ${autoIdx++}`;
        }

        results.push(classifyParsedRow({ raw: line, name, phone: norm.e164, displayPhone: norm.display, note }, existingPhones, seenInBatch));
      }

      if (!foundValid) {
        // Flag only lines that actually look like they contain an attempted phone number
        if (/\d{6,}/.test(line)) {
          results.push({
            raw: line,
            name: cleanContactName(line.replace(/\d[\d\s\-().]*/g, '')) || 'سطر غير واضح',
            phone: '',
            displayPhone: line.match(/\d[\d\s\-().]{5,}/)?.[0]?.trim() || '—',
            note: '',
            status: 'bad',
            reason: 'رقم غير مكتمل أو غير صحيح'
          });
        }
      }
    }

    return results;
  }

  function parseColumnsRow(cols, defaultCC, existingPhones, seenInBatch, fallbackName) {
    let phoneColIdx = -1;
    let normPhone = null;

    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (!col) continue;
      // Only treat cell as phone if it has mostly digits/phone symbols
      const stripped = col.replace(/[\s\-().+]/g, '');
      if (/^\d{8,15}$/.test(stripped)) {
        const norm = normalizePhone(col, defaultCC);
        if (norm && norm.valid) {
          phoneColIdx = i;
          normPhone = norm;
          break;
        }
      }
    }

    if (phoneColIdx === -1) return null;

    const otherCols = cols
      .map((c, idx) => (idx === phoneColIdx ? '' : cleanContactName(c)))
      .filter((c) => c && !/^\d{1,3}$/.test(c)); // ignore serial index column (1, 2, 3...)

    const name = otherCols[0] || fallbackName();
    const note = otherCols.slice(1).join(' • ');

    return classifyParsedRow(
      { raw: cols.join(' | '), name, phone: normPhone.e164, displayPhone: normPhone.display, note },
      existingPhones,
      seenInBatch
    );
  }

  function classifyParsedRow(item, existingPhones, seenInBatch) {
    if (seenInBatch.has(item.phone)) {
      return { ...item, status: 'dup', reason: 'مكرر في الإدخال' };
    }
    seenInBatch.add(item.phone);

    const isReplace = getSelectedImportAction() === 'replace';
    if (!isReplace && existingPhones.has(item.phone)) {
      return { ...item, status: 'dup', reason: 'موجود بالقائمة' };
    }
    return { ...item, status: 'ok' };
  }

  function personalizeMessage(template, contact) {
    const raw = String(template || '');
    if (!contact) return raw;
    const first = getFirstName(contact.name);
    const full = contact.name || first;
    const note = contact.note || '';

    return raw
      .replace(/\{الاسم_الأول\}|\{الاسم_الاول\}|\{first_?name\}/gi, first)
      .replace(/\{الاسم\}|\{name\}/gi, full)
      .replace(/\{الملاحظة\}|\{اللجنة\}|\{note\}/gi, note)
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function buildWhatsAppUrl(phone, messageText) {
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    const encoded = encodeURIComponent(messageText || '');
    if (state.settings.waMode === 'app') {
      return encoded
        ? `whatsapp://send?phone=${cleanPhone}&text=${encoded}`
        : `whatsapp://send?phone=${cleanPhone}`;
    }
    return encoded
      ? `https://wa.me/${cleanPhone}?text=${encoded}`
      : `https://wa.me/${cleanPhone}`;
  }

  // ---------------- State Persistence ----------------
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return makeInitialState();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.lists) || parsed.lists.length === 0) {
        return makeInitialState();
      }
      return {
        ...makeInitialState(),
        ...parsed,
        settings: {
          ...makeInitialState().settings,
          ...(parsed.settings || {})
        }
      };
    } catch {
      return makeInitialState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      showToast('تعذّر حفظ البيانات — مساحة المتصفح ممتلئة', 'error');
    }
  }

  function getActiveList() {
    let list = state.lists.find((l) => l.id === state.activeListId);
    if (!list) {
      list = state.lists[0];
      state.activeListId = list.id;
    }
    return list;
  }

  // ---------------- IndexedDB Media Storage ----------------
  function openMediaDb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('No IndexedDB'));
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveImageToDb(record) {
    try {
      const db = await openMediaDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        if (record) tx.objectStore(IDB_STORE).put(record, 'current_image');
        else tx.objectStore(IDB_STORE).delete('current_image');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {
      // ignore quietly on restricted private browsing
    }
  }

  async function loadImageFromDb() {
    try {
      const db = await openMediaDb();
      const record = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get('current_image');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (record && record.blob) {
        if (attachedImage?.url) URL.revokeObjectURL(attachedImage.url);
        attachedImage = {
          blob: record.blob,
          name: record.name || 'image.jpg',
          size: record.blob.size,
          mime: record.blob.type || 'image/jpeg',
          url: URL.createObjectURL(record.blob)
        };
        renderImageUI();
        renderSendView();
      }
    } catch {
      // ignore
    }
  }

  async function compressImageIfNeeded(file) {
    // Keep small files untouched
    if (file.size <= 900 * 1024) return file;
    return new Promise((resolve) => {
      const img = new Image();
      const tempUrl = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(tempUrl);
        const maxDim = 1600;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => resolve(blob || file),
          'image/jpeg',
          0.86
        );
      };
      img.onerror = () => {
        URL.revokeObjectURL(tempUrl);
        resolve(file);
      };
      img.src = tempUrl;
    });
  }

  // Convert any image blob to PNG blob (required by iOS Safari ClipboardItem)
  async function convertBlobToPng(blob) {
    if (blob.type === 'image/png') return blob;
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(blob);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        canvas.getContext('2d').drawImage(img, 0, 0);
        canvas.toBlob((png) => {
          if (png) resolve(png);
          else reject(new Error('PNG conversion failed'));
        }, 'image/png');
      };
      img.onerror = (e) => {
        URL.revokeObjectURL(url);
        reject(e);
      };
      img.src = url;
    });
  }

  async function copyAttachedImage() {
    if (!attachedImage?.blob) return;
    try {
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
        throw new Error('Unsupported');
      }
      const pngBlob = await convertBlobToPng(attachedImage.blob);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      showToast('تم نسخ الصورة! اعمل Paste جوه شات واتساب 📋', 'success');
    } catch {
      showToast('جرّب زر «مشاركة لواتساب» أو احفظ الصورة واختارها من المعرض', 'error');
    }
  }

  async function shareAttachedImage(contact = null) {
    if (!attachedImage?.blob) return;
    try {
      const ext = attachedImage.mime.includes('png') ? 'png' : 'jpg';
      const file = new File([attachedImage.blob], attachedImage.name || `daam.${ext}`, {
        type: attachedImage.blob.type || 'image/jpeg'
      });
      const text = personalizeMessage(state.message, contact);
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          text: text || undefined
        });
      } else if (navigator.share) {
        await navigator.share({ text });
      } else {
        showToast('المشاركة المباشرة غير متاحة على هذا المتصفح', 'error');
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        showToast('تعذرت مشاركة الصورة — جرّب «نسخ الصورة»', 'error');
      }
    }
  }

  async function copyText(text, successMsg = 'تم النسخ ✅') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        showToast(successMsg, 'success');
      } catch {
        showToast('تعذر النسخ تلقائياً', 'error');
      }
      ta.remove();
    }
  }

  // ---------------- DOM References ----------------
  const el = {
    activeListPill: document.getElementById('activeListPill'),
    activeListNameLabel: document.getElementById('activeListNameLabel'),
    openInstallGuideBtn: document.getElementById('openInstallGuideBtn'),
    progressListSubtitle: document.getElementById('progressListSubtitle'),
    statSentHero: document.getElementById('statSentHero'),
    statTotalHero: document.getElementById('statTotalHero'),
    statPctBadge: document.getElementById('statPctBadge'),
    progressBarFill: document.getElementById('progressBarFill'),
    statSentInline: document.getElementById('statSentInline'),
    statPendingInline: document.getElementById('statPendingInline'),
    statSkippedWrap: document.getElementById('statSkippedWrap'),
    statSkippedInline: document.getElementById('statSkippedInline'),
    heroContainer: document.getElementById('heroContainer'),
    queueToolbar: document.getElementById('queueToolbar'),
    searchInput: document.getElementById('searchInput'),
    clearSearchBtn: document.getElementById('clearSearchBtn'),
    chipPendingCount: document.getElementById('chipPendingCount'),
    chipAllCount: document.getElementById('chipAllCount'),
    chipSentCount: document.getElementById('chipSentCount'),
    chipSkippedCount: document.getElementById('chipSkippedCount'),
    contactsList: document.getElementById('contactsList'),
    pendingTabBadge: document.getElementById('pendingTabBadge'),

    messageInput: document.getElementById('messageInput'),
    msgCharCount: document.getElementById('msgCharCount'),
    saveAsTemplateBtn: document.getElementById('saveAsTemplateBtn'),
    imageFileInput: document.getElementById('imageFileInput'),
    imagePickerEmpty: document.getElementById('imagePickerEmpty'),
    attachedImageBox: document.getElementById('attachedImageBox'),
    attachedImagePreview: document.getElementById('attachedImagePreview'),
    attachedImageName: document.getElementById('attachedImageName'),
    attachedImageSize: document.getElementById('attachedImageSize'),
    copyImageMsgTabBtn: document.getElementById('copyImageMsgTabBtn'),
    shareImageMsgTabBtn: document.getElementById('shareImageMsgTabBtn'),
    changeImageBtn: document.getElementById('changeImageBtn'),
    removeImageBtn: document.getElementById('removeImageBtn'),
    previewSamplePerson: document.getElementById('previewSamplePerson'),
    previewBubbleImg: document.getElementById('previewBubbleImg'),
    previewBubbleText: document.getElementById('previewBubbleText'),
    templatesList: document.getElementById('templatesList'),
    templatesCountLabel: document.getElementById('templatesCountLabel'),

    pasteInput: document.getElementById('pasteInput'),
    loadSampleBtn: document.getElementById('loadSampleBtn'),
    pasteFromClipboardBtn: document.getElementById('pasteFromClipboardBtn'),
    clearPasteBtn: document.getElementById('clearPasteBtn'),
    excelFileInput: document.getElementById('excelFileInput'),
    excelDropZone: document.getElementById('excelDropZone'),
    excelFileInfo: document.getElementById('excelFileInfo'),
    excelFileInfoText: document.getElementById('excelFileInfoText'),
    sheetSelectorWrap: document.getElementById('sheetSelectorWrap'),
    sheetSelect: document.getElementById('sheetSelect'),
    singleContactForm: document.getElementById('singleContactForm'),
    singleNameInput: document.getElementById('singleNameInput'),
    singlePhoneInput: document.getElementById('singlePhoneInput'),
    singleNoteInput: document.getElementById('singleNoteInput'),
    importPreviewCard: document.getElementById('importPreviewCard'),
    importSummaryPills: document.getElementById('importSummaryPills'),
    importPreviewList: document.getElementById('importPreviewList'),
    modeAppendCard: document.getElementById('modeAppendCard'),
    modeReplaceCard: document.getElementById('modeReplaceCard'),
    confirmImportBtn: document.getElementById('confirmImportBtn'),
    confirmImportBtnText: document.getElementById('confirmImportBtnText'),

    campaignsList: document.getElementById('campaignsList'),
    createListBtn: document.getElementById('createListBtn'),
    copyReportBtn: document.getElementById('copyReportBtn'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    waModeSelect: document.getElementById('waModeSelect'),
    countryCodeInput: document.getElementById('countryCodeInput'),
    autoMarkSentToggle: document.getElementById('autoMarkSentToggle'),
    resetStatusesBtn: document.getElementById('resetStatusesBtn'),
    removeSentBtn: document.getElementById('removeSentBtn'),
    clearListContactsBtn: document.getElementById('clearListContactsBtn'),

    returnBanner: document.getElementById('returnBanner'),
    returnBannerTitle: document.getElementById('returnBannerTitle'),
    returnBannerSub: document.getElementById('returnBannerSub'),
    returnBannerUndo: document.getElementById('returnBannerUndo'),
    returnBannerOk: document.getElementById('returnBannerOk'),

    modalBackdrop: document.getElementById('modalBackdrop'),
    modalTitle: document.getElementById('modalTitle'),
    modalBody: document.getElementById('modalBody'),
    modalCloseBtn: document.getElementById('modalCloseBtn'),
    toastContainer: document.getElementById('toastContainer')
  };

  // ---------------- Toast & Modal ----------------
  function showToast(message, type = 'default', actionLabel = null, onAction = null, duration = 3000) {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const span = document.createElement('span');
    span.textContent = message;
    toast.appendChild(span);

    if (actionLabel && typeof onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = actionLabel;
      btn.addEventListener('click', () => {
        onAction();
        toast.remove();
      });
      toast.appendChild(btn);
    }

    el.toastContainer.appendChild(toast);
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-6px)';
      toast.style.transition = 'all 0.2s ease';
      setTimeout(() => toast.remove(), 220);
    }, duration);
  }

  function openModal(title, contentNodeOrHtml) {
    el.modalTitle.textContent = title;
    el.modalBody.innerHTML = '';
    if (typeof contentNodeOrHtml === 'string') {
      el.modalBody.innerHTML = contentNodeOrHtml;
    } else {
      el.modalBody.appendChild(contentNodeOrHtml);
    }
    el.modalBackdrop.hidden = false;
  }

  function closeModal() {
    el.modalBackdrop.hidden = true;
    el.modalBody.innerHTML = '';
  }

  // ---------------- Navigation ----------------
  function switchTab(tab) {
    state.activeTab = tab;
    saveState();

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    document.querySelectorAll('.view').forEach((view) => {
      view.classList.toggle('active', view.id === `view-${tab}`);
    });

    if (tab === 'send') renderSendView();
    if (tab === 'message') renderMessageView();
    if (tab === 'settings') renderSettingsView();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ---------------- WhatsApp Send Action ----------------
  function openWhatsAppForContact(contact) {
    if (!contact) return;
    const list = getActiveList();
    const messageText = personalizeMessage(state.message, contact);
    const url = buildWhatsAppUrl(contact.phone, messageText);

    // Record undo snapshot before changing status
    const prevStatus = contact.status || 'pending';
    const prevSentAt = contact.sentAt || null;

    if (state.settings.autoMarkSent) {
      contact.status = 'sent';
      contact.sentAt = Date.now();
      saveState();

      lastOpened = {
        listId: list.id,
        contactId: contact.id,
        name: contact.name,
        prevStatus,
        prevSentAt,
        at: Date.now()
      };

      renderSendView();
      showToast(
        `تم فتح شات ${getFirstName(contact.name)} وتحديده «تم»`,
        'success',
        'تراجع',
        () => revertContactStatus(list.id, contact.id, prevStatus, prevSentAt),
        4500
      );
    }

    // Open WhatsApp reliably on iOS Safari without popup blockers
    const a = document.createElement('a');
    a.href = url;
    if (state.settings.waMode !== 'app') {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function revertContactStatus(listId, contactId, prevStatus, prevSentAt) {
    const list = state.lists.find((l) => l.id === listId);
    const contact = list?.contacts.find((c) => c.id === contactId);
    if (!contact) return;
    contact.status = prevStatus || 'pending';
    contact.sentAt = prevSentAt || null;
    saveState();
    lastOpened = null;
    el.returnBanner.hidden = true;
    renderSendView();
    showToast(`رجّعنا ${getFirstName(contact.name)} لقائمة المتبقي`);
  }

  function cycleContactStatus(contact) {
    if (contact.status === 'sent') {
      contact.status = 'pending';
      contact.sentAt = null;
    } else {
      contact.status = 'sent';
      contact.sentAt = Date.now();
    }
    saveState();
    renderSendView();
  }

  function skipContact(contact) {
    const list = getActiveList();
    // Mark as skipped and keep queue flowing
    contact.status = 'skipped';
    saveState();
    renderSendView();
    showToast(`تم تأجيل ${getFirstName(contact.name)}`, 'default', 'تراجع', () => {
      const c = list.contacts.find((x) => x.id === contact.id);
      if (c) {
        c.status = 'pending';
        saveState();
        renderSendView();
      }
    });
  }

  // ---------------- Render: Header & Progress ----------------
  function renderHeaderAndStats() {
    const list = getActiveList();
    el.activeListNameLabel.textContent = list.name;
    el.progressListSubtitle.textContent = `تقدّم «${list.name}»`;

    const total = list.contacts.length;
    const sent = list.contacts.filter((c) => c.status === 'sent').length;
    const skipped = list.contacts.filter((c) => c.status === 'skipped').length;
    const pending = list.contacts.filter((c) => !c.status || c.status === 'pending').length;
    const pct = total ? Math.round((sent / total) * 100) : 0;

    el.statSentHero.textContent = sent;
    el.statTotalHero.textContent = total;
    el.statPctBadge.textContent = `${pct}%`;
    el.progressBarFill.style.width = `${pct}%`;
    el.statSentInline.textContent = sent;
    el.statPendingInline.textContent = pending;
    el.statSkippedInline.textContent = skipped;
    el.statSkippedWrap.hidden = skipped === 0;

    el.chipPendingCount.textContent = pending;
    el.chipAllCount.textContent = total;
    el.chipSentCount.textContent = sent;
    el.chipSkippedCount.textContent = skipped;

    if (pending > 0) {
      el.pendingTabBadge.textContent = pending > 99 ? '99+' : pending;
      el.pendingTabBadge.hidden = false;
    } else {
      el.pendingTabBadge.hidden = true;
    }

    return { list, total, sent, skipped, pending };
  }

  // ---------------- Render: Send View ----------------
  function renderSendView() {
    const { list, total, sent, skipped, pending } = renderHeaderAndStats();
    el.queueToolbar.hidden = total === 0;

    // Update filter chip active state
    document.querySelectorAll('.filter-chips .chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.filter === state.filter);
    });

    // Find next pending contact for Hero Card
    const nextPending = list.contacts.find((c) => !c.status || c.status === 'pending');

    if (total === 0) {
      el.heroContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>
          </div>
          <h2 class="empty-title">لسه مفيش أرقام في «${escapeHtml(list.name)}»</h2>
          <p class="empty-desc">انسخ الأسماء والأرقام من شيت الإكسيل أو ارفع الملف مباشرة، وبعدها ابعتلك لكل متطوع على واتساب بضغطة واحدة والرسالة جاهزة.</p>
          <div class="empty-actions">
            <button type="button" class="btn-primary btn-block" id="emptyGoImportBtn">إضافة الأرقام من الإكسيل</button>
            <button type="button" class="btn-soft btn-block" id="emptyGoMessageBtn">مراجعة نص الرسالة</button>
          </div>
        </div>
      `;
      document.getElementById('emptyGoImportBtn')?.addEventListener('click', () => switchTab('import'));
      document.getElementById('emptyGoMessageBtn')?.addEventListener('click', () => switchTab('message'));
      el.contactsList.innerHTML = '';
      return;
    }

    if (!nextPending) {
      const msg = skipped > 0
        ? `أرسلت لكل المتاح (${sent} متطوع)، ولسه فيه ${skipped} مؤجلين تقدر ترجعلهم.`
        : `عاش يا بطل! بعتّ رسالة الدعم لكل القائمة (${sent} من ${total}).`;
      el.heroContainer.innerHTML = `
        <div class="empty-state done">
          <div class="empty-icon">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="M22 4 12 14.01l-3-3"/></svg>
          </div>
          <h2 class="empty-title">خلصت القائمة كلها! 🎉</h2>
          <p class="empty-desc">${msg}</p>
          <div class="empty-actions">
            <button type="button" class="btn-primary btn-block" id="doneCopyReportBtn">نسخ تقرير الإنجاز لليدر</button>
            ${skipped > 0 ? '<button type="button" class="btn-soft btn-block" id="doneShowSkippedBtn">عرض المؤجلين (' + skipped + ')</button>' : '<button type="button" class="btn-soft btn-block" id="doneAddMoreBtn">إضافة دفعة جديدة</button>'}
          </div>
        </div>
      `;
      document.getElementById('doneCopyReportBtn')?.addEventListener('click', copyProgressReport);
      document.getElementById('doneShowSkippedBtn')?.addEventListener('click', () => {
        state.filter = 'skipped';
        saveState();
        renderSendView();
      });
      document.getElementById('doneAddMoreBtn')?.addEventListener('click', () => switchTab('import'));
    } else {
      const personalized = personalizeMessage(state.message, nextPending);
      const hasMsg = Boolean(personalized);
      const queueNum = sent + skipped + 1;
      const firstName = getFirstName(nextPending.name);

      el.heroContainer.innerHTML = `
        <div class="hero-send-card">
          <div class="hero-eyebrow-row">
            <span class="hero-badge">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
              التالي في الدور
            </span>
            <span class="hero-queue-pos ltr-num">${queueNum} / ${total}</span>
          </div>

          <div class="hero-person">
            <div class="avatar-circle lg">${escapeHtml(getInitial(nextPending.name))}</div>
            <div class="hero-person-info">
              <h2 class="hero-name">${escapeHtml(nextPending.name)}</h2>
              <div class="hero-meta">
                <span class="hero-phone ltr-num">${escapeHtml(formatDisplayPhone(nextPending.phone, state.settings.countryCode))}</span>
                ${nextPending.note ? `<span class="tag-chip">${escapeHtml(nextPending.note)}</span>` : ''}
              </div>
            </div>
          </div>

          <div class="hero-msg-preview">
            ${hasMsg
              ? `<div class="hero-msg-bubble">${escapeHtml(personalized)}</div>`
              : `<div class="hero-msg-empty"><span>لم تكتب رسالة بعد — سيفتح الشات فارغاً.</span><button type="button" class="text-link-btn" id="heroWriteMsgBtn">اكتب رسالة</button></div>`
            }
          </div>

          ${attachedImage ? `
            <div class="hero-img-strip">
              <img src="${attachedImage.url}" class="hero-img-thumb" alt="الصورة المرفقة" />
              <div class="hero-img-info">
                <p class="hero-img-title">صورة مرفقة جاهزة</p>
                <p class="hero-img-sub">انسخها واعمل Paste جوه الشات</p>
              </div>
              <div class="hero-img-btns">
                <button type="button" class="btn-xs primary" id="heroCopyImgBtn">نسخ</button>
                <button type="button" class="btn-xs wa" id="heroShareImgBtn">مشاركة</button>
              </div>
            </div>
          ` : ''}

          <button type="button" class="btn-wa-primary" id="heroSendBtn">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.15 1.59 5.95L0 24l6.33-1.66a11.86 11.86 0 0 0 5.73 1.46h.01c6.55 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42zM12.07 21.8h-.01a9.87 9.87 0 0 1-5.03-1.38l-.36-.21-3.75.98 1-3.66-.24-.38a9.86 9.86 0 0 1-1.51-5.25c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.82 9.82 0 0 1 2.9 7c0 5.45-4.44 9.89-9.9 9.89zm5.43-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.48-1.77-1.66-2.07-.17-.3-.02-.46.13-.6.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.06 2.88 1.21 3.08c.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.69.62.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35z"/></svg>
            <span>افتح واتساب وابعت لـ ${escapeHtml(firstName)}</span>
          </button>

          <div class="hero-secondary-actions">
            <button type="button" class="btn-soft" id="heroSkipBtn">تأجيل</button>
            <button type="button" class="btn-soft" id="heroCopyMsgBtn">نسخ النص</button>
            <button type="button" class="btn-soft" id="heroMarkDoneBtn">تحديد «تم»</button>
          </div>
        </div>
      `;

      document.getElementById('heroSendBtn')?.addEventListener('click', () => openWhatsAppForContact(nextPending));
      document.getElementById('heroWriteMsgBtn')?.addEventListener('click', () => switchTab('message'));
      document.getElementById('heroCopyImgBtn')?.addEventListener('click', copyAttachedImage);
      document.getElementById('heroShareImgBtn')?.addEventListener('click', () => shareAttachedImage(nextPending));
      document.getElementById('heroSkipBtn')?.addEventListener('click', () => skipContact(nextPending));
      document.getElementById('heroCopyMsgBtn')?.addEventListener('click', () => {
        if (!personalized) {
          showToast('الرسالة فاضية حالياً');
          return;
        }
        copyText(personalized, `تم نسخ رسالة ${firstName} 📋`);
      });
      document.getElementById('heroMarkDoneBtn')?.addEventListener('click', () => {
        nextPending.status = 'sent';
        nextPending.sentAt = Date.now();
        saveState();
        renderSendView();
        showToast(`تم تحديد ${firstName} كمُرسل ✓`, 'success');
      });
    }

    // Filtered Queue List
    const q = normalizeTextDigits(state.search).toLowerCase().trim();
    const filtered = list.contacts.filter((c) => {
      const st = c.status || 'pending';
      if (state.filter !== 'all' && st !== state.filter) return false;
      if (!q) return true;
      return (
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.phone || '').includes(q.replace(/\D/g, '') || '__no__') ||
        String(formatDisplayPhone(c.phone)).replace(/\s/g, '').includes(q.replace(/\s/g, '')) ||
        String(c.note || '').toLowerCase().includes(q)
      );
    });

    if (filtered.length === 0) {
      el.contactsList.innerHTML = `<div class="card" style="text-align:center;color:var(--ink-3);font-size:0.86rem;font-weight:600;padding:24px 16px">لا توجد أسماء مطابقة للتصفية الحالية.</div>`;
      return;
    }

    el.contactsList.innerHTML = '';
    for (const contact of filtered) {
      const st = contact.status || 'pending';
      const isNext = nextPending && contact.id === nextPending.id;
      const row = document.createElement('div');
      row.className = `contact-row ${st === 'sent' ? 'sent' : st === 'skipped' ? 'skipped' : ''} ${isNext ? 'is-next' : ''}`;

      row.innerHTML = `
        <button type="button" class="status-toggle ${st === 'sent' ? 'sent' : st === 'skipped' ? 'skipped' : ''}" aria-label="تغيير حالة الإرسال لـ ${escapeHtml(contact.name)}">
          ${st === 'sent'
            ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
            : st === 'skipped'
              ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>'
              : ''}
        </button>
        <div class="contact-info">
          <div class="contact-name-line">
            <span class="contact-name">${escapeHtml(contact.name)}</span>
            ${st === 'sent' && contact.sentAt ? `<span class="contact-time">${escapeHtml(formatTimeShort(contact.sentAt))}</span>` : ''}
          </div>
          <div class="contact-phone-line">
            <span class="contact-phone ltr-num">${escapeHtml(formatDisplayPhone(contact.phone, state.settings.countryCode))}</span>
            ${contact.note ? `<span class="contact-note">${escapeHtml(contact.note)}</span>` : ''}
          </div>
        </div>
        <div class="contact-actions">
          <button type="button" class="row-wa-btn ${st === 'sent' ? 'sent-style' : ''}">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.5 0 .16 5.34.16 11.9c0 2.1.55 4.15 1.59 5.95L0 24l6.33-1.66a11.86 11.86 0 0 0 5.73 1.46h.01c6.55 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42z"/></svg>
            ${st === 'sent' ? 'تاني' : 'ابعت'}
          </button>
          <button type="button" class="row-more-btn" aria-label="خيارات إضافية لـ ${escapeHtml(contact.name)}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
          </button>
        </div>
      `;

      row.querySelector('.status-toggle').addEventListener('click', () => cycleContactStatus(contact));
      row.querySelector('.row-wa-btn').addEventListener('click', () => openWhatsAppForContact(contact));
      row.querySelector('.row-more-btn').addEventListener('click', () => openContactActionsModal(contact));

      el.contactsList.appendChild(row);
    }
  }

  function openContactActionsModal(contact) {
    const list = getActiveList();
    const personalized = personalizeMessage(state.message, contact);
    const wrap = document.createElement('div');
    wrap.className = 'action-sheet-list';

    const displayNum = formatDisplayPhone(contact.phone, state.settings.countryCode);
    const infoP = document.createElement('p');
    infoP.className = 'text-muted ltr-num';
    infoP.style.margin = '0 0 6px';
    infoP.style.textAlign = 'center';
    infoP.textContent = displayNum;
    wrap.appendChild(infoP);

    const addBtn = (label, cls, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `action-sheet-btn ${cls || ''}`;
      b.textContent = label;
      b.addEventListener('click', () => {
        closeModal();
        onClick();
      });
      wrap.appendChild(b);
    };

    addBtn('فتح واتساب مع الرسالة', 'wa', () => openWhatsAppForContact(contact));
    addBtn('نسخ الرسالة المخصصة لهذا الشخص', '', () => copyText(personalized || '', 'تم نسخ الرسالة 📋'));
    addBtn('نسخ الرقم فقط', '', () => copyText('0' + contact.phone.replace(/^20/, ''), 'تم نسخ الرقم 📋'));
    addBtn('اتصال هاتفي', '', () => { window.location.href = `tel:+${contact.phone}`; });
    addBtn(contact.status === 'skipped' ? 'إرجاع لقائمة المتبقي' : 'تأجيل (تخطي مؤقت)', '', () => {
      contact.status = contact.status === 'skipped' ? 'pending' : 'skipped';
      saveState();
      renderSendView();
    });
    addBtn('تعديل البيانات', '', () => openEditContactModal(contact));
    addBtn('حذف من القائمة', 'danger', () => {
      list.contacts = list.contacts.filter((c) => c.id !== contact.id);
      saveState();
      renderSendView();
      showToast(`تم حذف ${contact.name}`);
    });

    openModal(contact.name, wrap);
  }

  function openEditContactModal(contact) {
    const form = document.createElement('form');
    form.innerHTML = `
      <div class="form-group">
        <label class="field-label">الاسم</label>
        <input type="text" name="name" class="input" value="${escapeHtml(contact.name)}" required />
      </div>
      <div class="form-group">
        <label class="field-label">الرقم</label>
        <input type="tel" name="phone" class="input ltr-num" value="${escapeHtml('+' + contact.phone)}" inputmode="tel" required />
      </div>
      <div class="form-group">
        <label class="field-label">اللجنة / ملاحظة</label>
        <input type="text" name="note" class="input" value="${escapeHtml(contact.note || '')}" />
      </div>
      <button type="submit" class="btn-primary btn-block">حفظ التعديلات</button>
    `;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const norm = normalizePhone(form.phone.value, state.settings.countryCode);
      if (!norm || !norm.valid) {
        showToast('من فضلك أدخل رقم موبايل صحيح', 'error');
        return;
      }
      contact.name = form.name.value.trim() || contact.name;
      contact.phone = norm.e164;
      contact.note = form.note.value.trim();
      saveState();
      closeModal();
      renderSendView();
      showToast('تم تحديث البيانات ✅', 'success');
    });
    openModal('تعديل بيانات المتطوع', form);
  }

  // ---------------- Render: Message View ----------------
  function renderMessageView() {
    el.messageInput.value = state.message;
    updateMessagePreview();
    renderImageUI();
    renderTemplatesList();
  }

  function updateMessagePreview() {
    const text = el.messageInput.value;
    el.msgCharCount.textContent = `${text.length} حرف`;

    const sampleContact = getActiveList().contacts[0] || {
      name: 'أحمد محمد',
      note: 'لجنة الميديا'
    };
    el.previewSamplePerson.textContent = `مثال: ${getFirstName(sampleContact.name)}`;
    const personalized = personalizeMessage(text, sampleContact);
    el.previewBubbleText.textContent = personalized || 'اكتب رسالتك بالأعلى لتظهر المعاينة هنا...';
    if (attachedImage?.url) {
      el.previewBubbleImg.src = attachedImage.url;
      el.previewBubbleImg.hidden = false;
    } else {
      el.previewBubbleImg.hidden = true;
    }
  }

  function renderImageUI() {
    if (attachedImage?.url) {
      el.imagePickerEmpty.hidden = true;
      el.attachedImageBox.hidden = false;
      el.attachedImagePreview.src = attachedImage.url;
      el.attachedImageName.textContent = attachedImage.name;
      el.attachedImageSize.textContent = formatBytes(attachedImage.size);
    } else {
      el.imagePickerEmpty.hidden = false;
      el.attachedImageBox.hidden = true;
    }
    updateMessagePreview();
  }

  function renderTemplatesList() {
    el.templatesCountLabel.textContent = `${state.templates.length} قوالب`;
    el.templatesList.innerHTML = '';

    if (state.templates.length === 0) {
      el.templatesList.innerHTML = `<p class="text-muted" style="text-align:center;margin:8px 0">مفيش قوالب محفوظة حالياً.</p>`;
      return;
    }

    for (const tpl of state.templates) {
      const isCurrent = state.message.trim() === tpl.text.trim();
      const card = document.createElement('div');
      card.className = `template-item ${isCurrent ? 'active' : ''}`;
      card.innerHTML = `
        <div class="template-head">
          <span class="template-name">${escapeHtml(tpl.name)}</span>
          ${isCurrent ? '<span class="tag-chip">مُفعّل</span>' : ''}
        </div>
        <p class="template-snippet">${escapeHtml(tpl.text)}</p>
        <div class="template-actions">
          <button type="button" class="btn-xs primary use-tpl-btn">استخدام</button>
          <button type="button" class="btn-xs del-tpl-btn" style="color:var(--danger)">حذف</button>
        </div>
      `;
      card.querySelector('.use-tpl-btn').addEventListener('click', () => {
        state.message = tpl.text;
        saveState();
        renderMessageView();
        showToast(`تم تفعيل قالب «${tpl.name}» ✅`, 'success');
      });
      card.querySelector('.del-tpl-btn').addEventListener('click', () => {
        state.templates = state.templates.filter((t) => t.id !== tpl.id);
        saveState();
        renderTemplatesList();
        showToast('تم حذف القالب');
      });
      el.templatesList.appendChild(card);
    }
  }

  function insertAtCursor(textarea, insertion) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    textarea.value = textarea.value.slice(0, start) + insertion + textarea.value.slice(end);
    textarea.focus();
    const pos = start + insertion.length;
    textarea.setSelectionRange(pos, pos);
    state.message = textarea.value;
    saveState();
    updateMessagePreview();
  }

  function wrapSelection(textarea, wrapper) {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const selected = textarea.value.slice(start, end) || 'نص';
    const next = `${wrapper}${selected}${wrapper}`;
    textarea.value = textarea.value.slice(0, start) + next + textarea.value.slice(end);
    textarea.focus();
    textarea.setSelectionRange(start + wrapper.length, start + wrapper.length + selected.length);
    state.message = textarea.value;
    saveState();
    updateMessagePreview();
  }

  // ---------------- Import Logic ----------------
  function getSelectedImportAction() {
    const checked = document.querySelector('input[name="importAction"]:checked');
    return checked ? checked.value : 'append';
  }

  function switchImportMode(mode) {
    document.querySelectorAll('.segmented .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.importMode === mode);
    });
    document.getElementById('importPanePaste').hidden = mode !== 'paste';
    document.getElementById('importPaneFile').hidden = mode !== 'file';
    document.getElementById('importPaneSingle').hidden = mode !== 'single';

    if (mode === 'single') {
      el.importPreviewCard.hidden = true;
    } else if (parsedPreview.length > 0) {
      el.importPreviewCard.hidden = false;
    }
  }

  function refreshParsedPreview(rows) {
    parsedPreview = rows;
    if (!rows || rows.length === 0) {
      el.importPreviewCard.hidden = true;
      return;
    }

    // Re-classify duplicates against active list & chosen mode
    const existingPhones = new Set(getActiveList().contacts.map((c) => c.phone));
    const seen = new Set();
    const isReplace = getSelectedImportAction() === 'replace';

    parsedPreview = rows.map((row) => {
      if (row.status === 'bad' || !row.phone) return row;
      if (seen.has(row.phone)) return { ...row, status: 'dup', reason: 'مكرر في الإدخال' };
      seen.add(row.phone);
      if (!isReplace && existingPhones.has(row.phone)) return { ...row, status: 'dup', reason: 'موجود بالقائمة' };
      return { ...row, status: 'ok', reason: '' };
    });

    const okCount = parsedPreview.filter((r) => r.status === 'ok').length;
    const dupCount = parsedPreview.filter((r) => r.status === 'dup').length;
    const badCount = parsedPreview.filter((r) => r.status === 'bad').length;

    el.importSummaryPills.innerHTML = `
      <span class="stat-pill ok">جاهز للإضافة: ${okCount}</span>
      ${dupCount ? `<span class="stat-pill dup">مكرر (سيُتجاهل): ${dupCount}</span>` : ''}
      ${badCount ? `<span class="stat-pill bad">غير صالح: ${badCount}</span>` : ''}
    `;

    el.importPreviewList.innerHTML = parsedPreview.slice(0, 120).map((r) => `
      <div class="preview-row ${r.status === 'bad' ? 'bad' : r.status === 'dup' ? 'dup' : ''}">
        <span class="preview-name">${escapeHtml(r.name)}${r.note ? ` <small style="color:var(--ink-3);font-weight:500">(${escapeHtml(r.note)})</small>` : ''}</span>
        <span class="ltr-num" style="font-weight:700;font-size:0.78rem">${escapeHtml(r.displayPhone)}${r.reason ? ` • ${escapeHtml(r.reason)}` : ''}</span>
      </div>
    `).join('');

    if (parsedPreview.length > 120) {
      el.importPreviewList.innerHTML += `<div class="preview-row" style="justify-content:center;color:var(--ink-3)">+ ${parsedPreview.length - 120} صف إضافي</div>`;
    }

    el.confirmImportBtn.disabled = okCount === 0;
    el.confirmImportBtnText.textContent = isReplace
      ? `استبدال القائمة بـ ${okCount} رقم`
      : `إضافة ${okCount} رقم والبدء بالإرسال`;
    el.importPreviewCard.hidden = false;
  }

  function handleExcelFile(file) {
    if (!file) return;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const reader = new FileReader();

    if ((ext === 'xlsx' || ext === 'xls') && typeof XLSX !== 'undefined') {
      reader.onload = (e) => {
        try {
          const data = new Uint8Array(e.target.result);
          const wb = XLSX.read(data, { type: 'array' });
          lastWorkbook = wb;
          el.excelFileInfo.hidden = false;
          el.excelFileInfoText.textContent = `تم قراءة ملف «${file.name}» بنجاح (${wb.SheetNames.length} شيت).`;

          if (wb.SheetNames.length > 1) {
            el.sheetSelectorWrap.hidden = false;
            el.sheetSelect.innerHTML = wb.SheetNames.map((n, i) => `<option value="${i}">${escapeHtml(n)}</option>`).join('');
          } else {
            el.sheetSelectorWrap.hidden = true;
          }
          parseWorkbookSheet(0);
        } catch (err) {
          console.error(err);
          showToast('تعذر قراءة ملف الإكسيل — جرّب حفظه كـ CSV أو انسخ الأعمدة والصقها', 'error');
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      // Plain CSV / TXT fallback
      reader.onload = (e) => {
        lastWorkbook = null;
        el.sheetSelectorWrap.hidden = true;
        el.excelFileInfo.hidden = false;
        el.excelFileInfoText.textContent = `تم قراءة ملف «${file.name}» بنجاح.`;
        const rows = parseRawTextToContacts(String(e.target.result || ''));
        refreshParsedPreview(rows);
      };
      reader.readAsText(file, 'utf-8');
    }
  }

  function parseWorkbookSheet(sheetIndex) {
    if (!lastWorkbook || typeof XLSX === 'undefined') return;
    const sheetName = lastWorkbook.SheetNames[sheetIndex] || lastWorkbook.SheetNames[0];
    const ws = lastWorkbook.Sheets[sheetName];
    const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
    const tsv = matrix
      .map((row) => row.map((cell) => String(cell ?? '').replace(/[\r\n\t]+/g, ' ').trim()).join('\t'))
      .filter((line) => line.replace(/\t/g, '').trim().length > 0)
      .join('\n');
    const rows = parseRawTextToContacts(tsv);
    refreshParsedPreview(rows);
  }

  function confirmImport() {
    const validRows = parsedPreview.filter((r) => r.status === 'ok');
    if (validRows.length === 0) return;

    const list = getActiveList();
    const isReplace = getSelectedImportAction() === 'replace';
    const newContacts = validRows.map((r) => ({
      id: uid('ct'),
      name: r.name,
      phone: r.phone,
      note: r.note || '',
      status: 'pending',
      sentAt: null
    }));

    if (isReplace) {
      list.contacts = newContacts;
    } else {
      list.contacts.push(...newContacts);
    }

    state.filter = 'pending';
    state.search = '';
    el.searchInput.value = '';
    el.clearSearchBtn.hidden = true;
    saveState();

    // Clear importer inputs
    parsedPreview = [];
    el.pasteInput.value = '';
    el.importPreviewCard.hidden = true;
    el.excelFileInfo.hidden = true;
    el.sheetSelectorWrap.hidden = true;
    el.excelFileInput.value = '';

    showToast(`تم ${isReplace ? 'استبدال القائمة بـ' : 'إضافة'} ${newContacts.length} متطوع ✅`, 'success');
    switchTab('send');
  }

  // ---------------- Render: Settings & Lists View ----------------
  function renderSettingsView() {
    el.waModeSelect.value = state.settings.waMode || 'wame';
    el.countryCodeInput.value = state.settings.countryCode || '20';
    el.autoMarkSentToggle.checked = Boolean(state.settings.autoMarkSent);

    el.campaignsList.innerHTML = '';
    for (const list of state.lists) {
      const total = list.contacts.length;
      const sent = list.contacts.filter((c) => c.status === 'sent').length;
      const active = list.id === state.activeListId;

      const item = document.createElement('div');
      item.className = `campaign-item ${active ? 'active' : ''}`;
      item.innerHTML = `
        <div class="campaign-info">
          <p class="campaign-name">${escapeHtml(list.name)} ${active ? '<span class="tag-chip" style="margin-inline-start:6px">مفتوحة</span>' : ''}</p>
          <p class="campaign-meta">تم الإرسال: ${sent} من ${total}</p>
        </div>
        <div class="flex gap-8">
          <button type="button" class="btn-xs rename-list-btn">تسمية</button>
          ${state.lists.length > 1 ? '<button type="button" class="btn-xs del-list-btn" style="color:var(--danger)">حذف</button>' : ''}
        </div>
      `;
      item.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        state.activeListId = list.id;
        state.filter = 'pending';
        saveState();
        renderHeaderAndStats();
        renderSettingsView();
        showToast(`تم التبديل إلى «${list.name}»`);
      });
      item.querySelector('.rename-list-btn').addEventListener('click', () => openRenameListModal(list));
      item.querySelector('.del-list-btn')?.addEventListener('click', () => {
        state.lists = state.lists.filter((l) => l.id !== list.id);
        if (state.activeListId === list.id) state.activeListId = state.lists[0].id;
        saveState();
        renderHeaderAndStats();
        renderSettingsView();
        showToast('تم حذف القائمة');
      });
      el.campaignsList.appendChild(item);
    }
  }

  function openCreateListModal() {
    const form = document.createElement('form');
    form.innerHTML = `
      <div class="form-group">
        <label class="field-label">اسم القائمة / الدفعة</label>
        <input type="text" name="name" class="input" placeholder="مثال: دفعة السبت أو حملة الشتاء" required />
      </div>
      <button type="submit" class="btn-primary btn-block">إنشاء القائمة</button>
    `;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = form.name.value.trim();
      if (!name) return;
      const newList = { id: uid('list'), name, createdAt: Date.now(), contacts: [] };
      state.lists.unshift(newList);
      state.activeListId = newList.id;
      state.filter = 'pending';
      saveState();
      closeModal();
      renderHeaderAndStats();
      renderSettingsView();
      showToast(`تم إنشاء قائمة «${name}» ✅`, 'success');
    });
    openModal('قائمة توزيع جديدة', form);
  }

  function openRenameListModal(list) {
    const form = document.createElement('form');
    form.innerHTML = `
      <div class="form-group">
        <label class="field-label">الاسم الجديد</label>
        <input type="text" name="name" class="input" value="${escapeHtml(list.name)}" required />
      </div>
      <button type="submit" class="btn-primary btn-block">حفظ</button>
    `;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = form.name.value.trim();
      if (!name) return;
      list.name = name;
      saveState();
      closeModal();
      renderHeaderAndStats();
      renderSettingsView();
      showToast('تم تحديث الاسم ✅', 'success');
    });
    openModal('تغيير اسم القائمة', form);
  }

  function openListSwitcherModal() {
    const wrap = document.createElement('div');
    wrap.className = 'action-sheet-list';
    for (const list of state.lists) {
      const sent = list.contacts.filter((c) => c.status === 'sent').length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `action-sheet-btn ${list.id === state.activeListId ? 'wa' : ''}`;
      b.innerHTML = `<span style="flex:1">${escapeHtml(list.name)}</span><small class="ltr-num" style="opacity:0.75">${sent}/${list.contacts.length}</small>`;
      b.addEventListener('click', () => {
        state.activeListId = list.id;
        state.filter = 'pending';
        saveState();
        closeModal();
        renderSendView();
      });
      wrap.appendChild(b);
    }
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn-primary btn-block mt-8';
    addBtn.textContent = '+ إنشاء قائمة جديدة';
    addBtn.addEventListener('click', () => {
      closeModal();
      openCreateListModal();
    });
    wrap.appendChild(addBtn);
    openModal('اختيار القائمة', wrap);
  }

  function openSaveTemplateModal() {
    const text = state.message.trim();
    if (!text) {
      showToast('اكتب نص الرسالة الأول', 'error');
      return;
    }
    const form = document.createElement('form');
    form.innerHTML = `
      <div class="form-group">
        <label class="field-label">اسم القالب</label>
        <input type="text" name="name" class="input" placeholder="مثال: رسالة حملة الإطعام" required />
      </div>
      <button type="submit" class="btn-primary btn-block">حفظ القالب</button>
    `;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = form.name.value.trim();
      if (!name) return;
      state.templates.unshift({ id: uid('tpl'), name, text });
      saveState();
      closeModal();
      renderTemplatesList();
      showToast(`تم حفظ قالب «${name}» ✅`, 'success');
    });
    openModal('حفظ الرسالة كقالب', form);
  }

  function openInstallGuideModal() {
    const div = document.createElement('div');
    div.innerHTML = `
      <p style="margin:0 0 10px;font-size:0.88rem;color:var(--ink-2)">ثبّت <strong>دعم صناع الحياة</strong> على شاشة الآيفون ليشتغل كتطبيق حقيقي بدون إنترنت:</p>
      <ol class="install-steps">
        <li>افتح الصفحة في متصفح <bdi dir="ltr"><strong>Safari</strong></bdi>.</li>
        <li>اضغط زر المشاركة <bdi dir="ltr"><strong>Share</strong></bdi> أسفل الشاشة.</li>
        <li>اختر <strong>إضافة إلى الشاشة الرئيسية</strong> (<bdi dir="ltr">Add to Home Screen</bdi>).</li>
        <li>اضغط <strong>إضافة</strong> (<bdi dir="ltr">Add</bdi>) — واستمتع بسرعة الإرسال!</li>
      </ol>
      <button type="button" class="btn-primary btn-block mt-12" id="installModalDoneBtn">تمام، فهمت</button>
    `;
    openModal('تثبيت التطبيق على الآيفون', div);
    document.getElementById('installModalDoneBtn')?.addEventListener('click', closeModal);
  }

  function copyProgressReport() {
    const list = getActiveList();
    const total = list.contacts.length;
    const sent = list.contacts.filter((c) => c.status === 'sent').length;
    const remaining = list.contacts.filter((c) => c.status !== 'sent');

    let report = `تقرير ملف الدعم والتواصل — صناع الحياة إسماعيلية ✅\n`;
    report += `القائمة: ${list.name}\n`;
    report += `تم الإرسال: ${sent} من ${total}\n`;
    report += `المتبقي: ${remaining.length}`;

    if (remaining.length > 0 && remaining.length <= 25) {
      report += `\n\nالأسماء المتبقية:\n`;
      report += remaining.map((c) => `- ${c.name} (${formatDisplayPhone(c.phone, state.settings.countryCode)})`).join('\n');
    }

    copyText(report, 'تم نسخ التقرير — جاهز تلصقه في جروب الفريق 📋');
  }

  function exportListCsv() {
    const list = getActiveList();
    if (list.contacts.length === 0) {
      showToast('القائمة فاضية — مفيش حاجة تتصدر', 'error');
      return;
    }
    const header = ['الاسم', 'الرقم', 'الملاحظة', 'الحالة', 'وقت الإرسال'];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const statusLabel = (s) => (s === 'sent' ? 'تم الإرسال' : s === 'skipped' ? 'مؤجل' : 'متبقي');
    const rows = list.contacts.map((c) => [
      c.name,
      c.phone.startsWith('201') && c.phone.length === 12 ? '0' + c.phone.slice(2) : '+' + c.phone,
      c.note || '',
      statusLabel(c.status),
      c.sentAt ? new Date(c.sentAt).toLocaleString('ar-EG') : ''
    ]);
    // UTF-8 BOM ensures Excel opens Arabic cleanly
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${list.name.replace(/\s+/g, '_')}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('تم تحميل ملف CSV ✅', 'success');
  }

  // ---------------- Event Wiring ----------------
  function bindEvents() {
    // Bottom tab navigation
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Header actions
    el.activeListPill.addEventListener('click', openListSwitcherModal);
    el.openInstallGuideBtn.addEventListener('click', openInstallGuideModal);

    // Search & filter chips
    el.searchInput.addEventListener('input', () => {
      state.search = el.searchInput.value;
      el.clearSearchBtn.hidden = !state.search;
      renderSendView();
    });
    el.clearSearchBtn.addEventListener('click', () => {
      state.search = '';
      el.searchInput.value = '';
      el.clearSearchBtn.hidden = true;
      renderSendView();
    });
    document.querySelectorAll('.filter-chips .chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        state.filter = chip.dataset.filter;
        saveState();
        renderSendView();
      });
    });

    // Message tab
    el.messageInput.addEventListener('input', () => {
      state.message = el.messageInput.value;
      saveState();
      updateMessagePreview();
    });
    el.saveAsTemplateBtn.addEventListener('click', openSaveTemplateModal);
    document.querySelectorAll('.var-chip').forEach((chip) => {
      chip.addEventListener('click', () => insertAtCursor(el.messageInput, chip.dataset.insert));
    });
    document.querySelectorAll('.fmt-chip').forEach((chip) => {
      chip.addEventListener('click', () => wrapSelection(el.messageInput, chip.dataset.wrap));
    });

    // Image attachment
    const triggerImagePicker = () => el.imageFileInput.click();
    el.imagePickerEmpty.addEventListener('click', triggerImagePicker);
    el.imagePickerEmpty.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') triggerImagePicker(); });
    el.changeImageBtn.addEventListener('click', triggerImagePicker);
    el.removeImageBtn.addEventListener('click', async () => {
      if (attachedImage?.url) URL.revokeObjectURL(attachedImage.url);
      attachedImage = null;
      await saveImageToDb(null);
      renderImageUI();
      renderSendView();
      showToast('تم حذف الصورة المرفقة');
    });
    el.copyImageMsgTabBtn.addEventListener('click', copyAttachedImage);
    el.shareImageMsgTabBtn.addEventListener('click', () => shareAttachedImage(getActiveList().contacts[0] || null));
    el.imageFileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const blob = await compressImageIfNeeded(file);
      if (attachedImage?.url) URL.revokeObjectURL(attachedImage.url);
      attachedImage = {
        blob,
        name: file.name || 'image.jpg',
        size: blob.size,
        mime: blob.type || file.type || 'image/jpeg',
        url: URL.createObjectURL(blob)
      };
      await saveImageToDb({ blob, name: attachedImage.name });
      renderImageUI();
      renderSendView();
      showToast('تم حفظ الصورة وجاهزة للنسخ أو المشاركة ✅', 'success');
      e.target.value = '';
    });

    // Import mode switcher
    document.querySelectorAll('.segmented .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchImportMode(btn.dataset.importMode));
    });

    // Paste importer
    el.pasteInput.addEventListener('input', () => {
      const rows = parseRawTextToContacts(el.pasteInput.value);
      refreshParsedPreview(rows);
    });
    el.loadSampleBtn.addEventListener('click', () => {
      el.pasteInput.value = [
        'الاسم\tالرقم\tاللجنة',
        'أحمد محمد\t01012345678\tميديا',
        'سارة علي\t1234567890\tتنظيم',
        'عمر حسن - ٠١١٢٢٣٣٤٤٥٥',
        '01556677889 مريم خالد',
        '+20 100 998 8776'
      ].join('\n');
      refreshParsedPreview(parseRawTextToContacts(el.pasteInput.value));
    });
    el.pasteFromClipboardBtn.addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) {
          showToast('الحافظة فاضية');
          return;
        }
        el.pasteInput.value = text;
        refreshParsedPreview(parseRawTextToContacts(text));
        showToast('تم اللصق من الحافظة ✅', 'success');
      } catch {
        showToast('اضغط مطوّلاً داخل المربع واختر Paste', 'default');
        el.pasteInput.focus();
      }
    });
    el.clearPasteBtn.addEventListener('click', () => {
      el.pasteInput.value = '';
      parsedPreview = [];
      el.importPreviewCard.hidden = true;
    });

    // Excel / CSV importer
    el.excelDropZone.addEventListener('click', () => el.excelFileInput.click());
    el.excelDropZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') el.excelFileInput.click(); });
    el.excelDropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.excelDropZone.classList.add('dragover');
    });
    el.excelDropZone.addEventListener('dragleave', () => el.excelDropZone.classList.remove('dragover'));
    el.excelDropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      el.excelDropZone.classList.remove('dragover');
      handleExcelFile(e.dataTransfer?.files?.[0]);
    });
    el.excelFileInput.addEventListener('change', (e) => handleExcelFile(e.target.files?.[0]));
    el.sheetSelect.addEventListener('change', (e) => parseWorkbookSheet(Number(e.target.value) || 0));

    // Import mode radio cards
    document.querySelectorAll('input[name="importAction"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        el.modeAppendCard.classList.toggle('selected', radio.value === 'append' && radio.checked || getSelectedImportAction() === 'append');
        el.modeReplaceCard.classList.toggle('selected', getSelectedImportAction() === 'replace');
        if (parsedPreview.length > 0) refreshParsedPreview(parsedPreview);
      });
    });
    el.confirmImportBtn.addEventListener('click', confirmImport);

    // Single contact form
    el.singleContactForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = el.singleNameInput.value.trim();
      const norm = normalizePhone(el.singlePhoneInput.value, state.settings.countryCode);
      const note = el.singleNoteInput.value.trim();
      if (!name) return;
      if (!norm || !norm.valid) {
        showToast('تأكد من كتابة رقم موبايل صحيح', 'error');
        return;
      }
      const list = getActiveList();
      if (list.contacts.some((c) => c.phone === norm.e164)) {
        showToast('الرقم ده موجود بالفعل في القائمة الحالية', 'error');
        return;
      }
      list.contacts.push({
        id: uid('ct'),
        name,
        phone: norm.e164,
        note,
        status: 'pending',
        sentAt: null
      });
      saveState();
      el.singleContactForm.reset();
      showToast(`تمت إضافة ${name} ✅`, 'success');
      switchTab('send');
    });

    // Settings tab
    el.createListBtn.addEventListener('click', openCreateListModal);
    el.copyReportBtn.addEventListener('click', copyProgressReport);
    el.exportCsvBtn.addEventListener('click', exportListCsv);
    el.waModeSelect.addEventListener('change', () => {
      state.settings.waMode = el.waModeSelect.value;
      saveState();
      showToast('تم حفظ طريقة فتح واتساب');
    });
    el.countryCodeInput.addEventListener('change', () => {
      state.settings.countryCode = normalizeCountryCode(el.countryCodeInput.value);
      el.countryCodeInput.value = state.settings.countryCode;
      saveState();
    });
    el.autoMarkSentToggle.addEventListener('change', () => {
      state.settings.autoMarkSent = el.autoMarkSentToggle.checked;
      saveState();
    });
    el.resetStatusesBtn.addEventListener('click', () => {
      const list = getActiveList();
      if (!list.contacts.length) return;
      list.contacts.forEach((c) => { c.status = 'pending'; c.sentAt = null; });
      state.filter = 'pending';
      saveState();
      renderSettingsView();
      renderHeaderAndStats();
      showToast('تمت إعادة تعيين كل الأرقام إلى «متبقي» ✅', 'success');
    });
    el.removeSentBtn.addEventListener('click', () => {
      const list = getActiveList();
      const before = list.contacts.length;
      list.contacts = list.contacts.filter((c) => c.status !== 'sent');
      const removed = before - list.contacts.length;
      saveState();
      renderSettingsView();
      renderHeaderAndStats();
      showToast(removed ? `تم حذف ${removed} من المرسَل إليهم` : 'مفيش مرسَل إليهم حالياً');
    });
    el.clearListContactsBtn.addEventListener('click', () => {
      const list = getActiveList();
      if (!list.contacts.length) return;
      const div = document.createElement('div');
      div.innerHTML = `
        <p style="margin:0 0 14px;font-size:0.9rem;color:var(--ink-2)">هل أنت متأكد من مسح كل الأرقام (${list.contacts.length}) في قائمة «<strong>${escapeHtml(list.name)}</strong>»؟</p>
        <div class="action-grid">
          <button type="button" class="btn-soft" id="cancelClearBtn">إلغاء</button>
          <button type="button" class="btn-danger-soft" id="confirmClearBtn">نعم، امسح</button>
        </div>
      `;
      openModal('تأكيد مسح القائمة', div);
      document.getElementById('cancelClearBtn')?.addEventListener('click', closeModal);
      document.getElementById('confirmClearBtn')?.addEventListener('click', () => {
        list.contacts = [];
        saveState();
        closeModal();
        renderSettingsView();
        renderHeaderAndStats();
        showToast('تم مسح القائمة');
      });
    });

    // Return-from-WhatsApp Banner
    el.returnBannerUndo.addEventListener('click', () => {
      if (lastOpened) {
        revertContactStatus(lastOpened.listId, lastOpened.contactId, lastOpened.prevStatus, lastOpened.prevSentAt);
      } else {
        el.returnBanner.hidden = true;
      }
    });
    el.returnBannerOk.addEventListener('click', () => {
      lastOpened = null;
      el.returnBanner.hidden = true;
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && lastOpened && Date.now() - lastOpened.at < 10 * 60 * 1000) {
        el.returnBannerTitle.textContent = `هل بعتّ الرسالة لـ ${getFirstName(lastOpened.name)}؟`;
        el.returnBannerSub.textContent = 'متحدد «تم» — تقدر ترجّعه متبقي بضغطة واحدة';
        el.returnBanner.hidden = false;
        clearTimeout(undoTimer);
        undoTimer = setTimeout(() => { el.returnBanner.hidden = true; }, 12000);
      }
    });

    // Modal close handlers
    el.modalCloseBtn.addEventListener('click', closeModal);
    el.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === el.modalBackdrop) closeModal();
    });
  }

  // ---------------- Service Worker Registration ----------------
  function registerSW() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // ---------------- Init ----------------
  function init() {
    bindEvents();
    switchTab(state.activeTab || 'send');
    loadImageFromDb();
    registerSW();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
