/**
 * Nalbuphine 止痛評估電子化系統 - Google 雲端與離線自動同步模組 (Google Sync Engine)
 */
class GoogleSyncManager {
  constructor() {
    this.storageKeyUrl = 'nalbuphine_gas_webapp_url';
    this.storageKeyLocalRecords = 'nalbuphine_local_records';
    
    // Default hardcoded Google Apps Script Web App URL for automatic zero-config sync!
    this.defaultGasUrl = 'https://script.google.com/macros/s/AKfycbxvJMmFTu241FlzbYjthzHRsiTrFgynZujRj2SrbIsnRbBc4vDLOpj2quW8mmn6Cz6dcQ/exec';
    
    this.gasUrl = localStorage.getItem(this.storageKeyUrl) || this.defaultGasUrl;
    
    // 啟動時自動清理舊版殘留在 localStorage 的龐大 pdfBase64，避免超出 5MB 容量上限
    this.cleanupLegacyStorage();

    if (!localStorage.getItem(this.storageKeyUrl)) {
      try {
        localStorage.setItem(this.storageKeyUrl, this.defaultGasUrl);
      } catch (e) {
        console.warn('無法寫入預設 GAS URL 至 localStorage:', e);
      }
    }

    this.initOnlineListener();
  }

  getGasUrl() {
    return this.gasUrl;
  }

  setGasUrl(url) {
    this.gasUrl = url.trim();
    try {
      localStorage.setItem(this.storageKeyUrl, this.gasUrl);
    } catch (e) {
      console.warn('無法寫入 GAS URL 至 localStorage:', e);
    }
  }

  initOnlineListener() {
    window.addEventListener('online', () => {
      this.updateOnlineStatusUI(true);
      this.syncPendingRecords();
    });

    window.addEventListener('offline', () => {
      this.updateOnlineStatusUI(false);
    });

    this.updateOnlineStatusUI(navigator.onLine);
  }

  updateOnlineStatusUI(isOnline) {
    const statusDot = document.getElementById('statusDot');
    const statusText = document.getElementById('statusText');
    if (statusDot && statusText) {
      if (isOnline && this.gasUrl) {
        statusDot.classList.remove('offline');
        statusText.textContent = '已連線 Google 雲端';
      } else if (!isOnline) {
        statusDot.classList.add('offline');
        statusText.textContent = '離線模式 (離線暫存)';
      } else {
        statusDot.classList.add('offline');
        statusText.textContent = '未綁定 Google 雲端';
      }
    }
  }

  getLocalRecords() {
    try {
      return JSON.parse(localStorage.getItem(this.storageKeyLocalRecords) || '[]');
    } catch (e) {
      return [];
    }
  }

  sanitizeRecordForStorage(record) {
    if (!record || typeof record !== 'object') return record;
    const { pdfBase64, ...rest } = record;
    return rest;
  }

  cleanupLegacyStorage() {
    try {
      const raw = localStorage.getItem(this.storageKeyLocalRecords);
      if (!raw) return;
      const records = JSON.parse(raw);
      if (!Array.isArray(records)) return;
      const hasLegacyPdf = records.some(r => r && Object.prototype.hasOwnProperty.call(r, 'pdfBase64'));
      if (hasLegacyPdf) {
        this.persistLocalRecords(records);
      }
    } catch (e) {
      console.warn('清理舊版 localStorage PDF 快取時發生錯誤:', e);
    }
  }

  persistLocalRecords(records) {
    const sanitized = (Array.isArray(records) ? records : []).map(r => this.sanitizeRecordForStorage(r));
    try {
      localStorage.setItem(this.storageKeyLocalRecords, JSON.stringify(sanitized));
      return true;
    } catch (err) {
      console.warn('localStorage 容量不足，啟動自動瘦身清理機制:', err);
    }

    // 階段 1：從最舊的「已同步雲端」紀錄開始移除簽名圖檔（保留文字與雲端連結）
    const slimmed = sanitized.map(r => ({
      ...r,
      data: r && r.data ? { ...r.data } : r.data
    }));
    for (let i = slimmed.length - 1; i >= 1; i--) {
      const rec = slimmed[i];
      if (rec && rec.status === 'synced' && rec.data) {
        rec.data.patientSignature = '';
        rec.data.emtSignature = '';
        rec.data.supervisorSignature = '';
        try {
          localStorage.setItem(this.storageKeyLocalRecords, JSON.stringify(slimmed));
          return true;
        } catch (e) {}
      }
    }

    // 階段 2：若仍不足，從最舊的「已同步雲端」紀錄開始裁剪筆數
    for (let i = slimmed.length - 1; i >= 1; i--) {
      if (slimmed[i] && slimmed[i].status === 'synced') {
        slimmed.splice(i, 1);
        try {
          localStorage.setItem(this.storageKeyLocalRecords, JSON.stringify(slimmed));
          return true;
        } catch (e) {}
      }
    }

    // 階段 3：最後防線，只保留最新一筆（避免阻斷線上儲存流程）
    while (slimmed.length > 1) {
      slimmed.pop();
      try {
        localStorage.setItem(this.storageKeyLocalRecords, JSON.stringify(slimmed));
        return true;
      } catch (e) {}
    }

    console.warn('localStorage 空間已滿且無法寫入本地紀錄，將繼續執行雲端上傳');
    return false;
  }

  saveOrUpdateLocalRecord(recordData) {
    const records = this.getLocalRecords();
    const recordToSave = this.sanitizeRecordForStorage(recordData);
    const existingIndex = records.findIndex(r => r.id === recordToSave.id);
    if (existingIndex >= 0) {
      records[existingIndex] = recordToSave;
    } else {
      records.unshift(recordToSave);
    }
    this.persistLocalRecords(records);
    return recordToSave;
  }

  deleteLocalRecord(recordId) {
    const records = this.getLocalRecords().filter(r => r.id !== recordId);
    this.persistLocalRecords(records);
    return records;
  }

  async submitRecord(formData, pdfBase64 = '', isUpdate = false, existingRecordId = '') {
    const recordId = isUpdate && existingRecordId ? existingRecordId : ('REC_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4));
    
    const record = {
      id: recordId,
      timestamp: new Date().toLocaleString('zh-TW'),
      data: formData,
      pdfBase64: pdfBase64,
      isUpdate: isUpdate,
      status: 'pending',
      syncError: ''
    };

    this.saveOrUpdateLocalRecord(record);

    if (this.gasUrl && navigator.onLine) {
      try {
        const response = await this.uploadToGas(record);
        if (response && response.result === 'success') {
          record.status = 'synced';
          record.driveUrl = response.driveUrl || '';
          record.sheetRow = response.sheetRow || '';
          this.updateLocalRecordStatus(record.id, 'synced', '', response.driveUrl);
          return { success: true, mode: 'cloud', driveUrl: response.driveUrl };
        }
      } catch (err) {
        console.warn('Sync to Google Drive failed, kept in local queue:', err);
        this.updateLocalRecordStatus(record.id, 'pending', err.message || '網路上傳失敗');
      }
    }

    return { 
      success: true, 
      mode: 'local', 
      message: this.gasUrl ? '離線狀態，已先暫存於平板，恢復連線後將自動上傳' : '資料已暫存於平板。請至設定綁定 Google 雲端網址' 
    };
  }

  async uploadToGas(record) {
    let fileName = '光明91_1151004_7777777.pdf';
    if (window.NalbuphinePdfGenerator && record.data) {
      fileName = NalbuphinePdfGenerator.getMinguoFileName(record.data);
    }

    const payload = {
      recordId: record.id,
      isUpdate: !!record.isUpdate,
      timestamp: record.timestamp,
      fileName: fileName,
      unit: record.data.unit || '光明91',
      date: record.data.date,
      time: record.data.time,
      formNo: record.data.formNo,
      gender: record.data.gender,
      age: record.data.age,
      conditions: record.data.conditions ? record.data.conditions.join(', ') : '',
      dosage: record.data.dosage || '5',
      wasteDosage: record.data.wasteDosage !== undefined ? record.data.wasteDosage : '0',
      route: record.data.route,
      repeatDose: record.data.repeatDose || '否',
      repeatDoseRemark: record.data.repeatDoseRemark || '',
      vasUnconscious: !!record.data.vasUnconscious,
      vasPre: record.data.vasUnconscious ? '' : record.data.vasPre,
      vasPost: record.data.vasUnconscious ? '' : record.data.vasPost,
      sideEffects: record.data.sideEffects ? record.data.sideEffects.join(', ') : '',
      sideEffectOther: record.data.sideEffectOther,
      satisfactionUnconscious: !!record.data.satisfactionUnconscious,
      satisfaction: record.data.satisfactionUnconscious ? '患者意識不清無法評估' : record.data.satisfaction,
      patientSignature: record.data.patientSignature,
      patientUnableToSign: !!record.data.patientUnableToSign,
      emtSignature: record.data.emtSignature,
      supervisorSignature: record.data.supervisorSignature || '',
      supervisorSignedAt: record.data.supervisorSignedAt || '',
      supervisorSignMode: record.data.supervisorSignMode || '',
      remoteSignId: record.data.remoteSignId || '',
      remoteSignToken: record.data.remoteSignToken || '',
      pdfBase64: record.pdfBase64
    };

    const response = await fetch(this.gasUrl, {
      method: 'POST',
      mode: 'cors',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload)
    });

    return await response.json();
  }

  async createRemoteSignRequest(signData) {
    if (!this.gasUrl || !navigator.onLine) {
      throw new Error('目前處於離線狀態或未綁定 Google 雲端網址');
    }
    const response = await fetch(this.gasUrl, {
      method: 'POST',
      mode: 'cors',
      redirect: 'follow',
      cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'createSignRequest',
        ...signData
      })
    });
    return await response.json();
  }

  async getRemoteSignStatus(signId, token) {
    if (!this.gasUrl || !navigator.onLine) {
      throw new Error('離線中');
    }
    const url = `${this.gasUrl}?action=getSignStatus&signId=${encodeURIComponent(signId)}&token=${encodeURIComponent(token)}&_t=${Date.now()}`;
    const response = await fetch(url, { method: 'GET', mode: 'cors', redirect: 'follow', cache: 'no-store' });
    return await response.json();
  }

  async submitSupervisorSign(signId, token, supervisorSignature) {
    if (!this.gasUrl || !navigator.onLine) {
      throw new Error('目前處於離線狀態，無法送出遠端簽核');
    }
    const bodyStr = JSON.stringify({
      action: 'submitSupervisorSign',
      signId,
      token,
      supervisorSignature
    });

    try {
      const response = await fetch(this.gasUrl, {
        method: 'POST',
        mode: 'cors',
        redirect: 'follow',
        cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: bodyStr
      });
      return await response.json();
    } catch (corsErr) {
      // iOS Safari / LINE 內建瀏覽器在 GAS 302 轉址時常會拋出 Load failed，但請求實際上已送達 GAS
      // 先輪詢確認第一次 POST 是否已經成功寫入（避免重複送出觸發「無法覆蓋」）
      for (let i = 0; i < 4; i++) {
        await new Promise(r => setTimeout(r, 1200));
        try {
          const check = await this.getRemoteSignStatus(signId, token);
          if (check && check.result === 'success' && check.status === 'signed') {
            return { result: 'success', status: 'signed', supervisorSignedAt: check.supervisorSignedAt };
          }
        } catch (e) {}
      }

      // 若仍未完成，改用 no-cors 補送（包裹 try/catch 避免轉址例外中斷）再輪詢確認
      try {
        await fetch(this.gasUrl, {
          method: 'POST',
          mode: 'no-cors',
          redirect: 'follow',
          cache: 'no-store',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: bodyStr
        });
      } catch (e) {}

      for (let i = 0; i < 5; i++) {
        await new Promise(r => setTimeout(r, 1200));
        try {
          const check = await this.getRemoteSignStatus(signId, token);
          if (check && check.result === 'success' && check.status === 'signed') {
            return { result: 'success', status: 'signed', supervisorSignedAt: check.supervisorSignedAt };
          }
        } catch (e) {}
      }

      throw corsErr;
    }
  }

  updateLocalRecordStatus(id, status, errorMsg = '', driveUrl = '') {
    const records = this.getLocalRecords();
    const target = records.find(r => r.id === id);
    if (target) {
      target.status = status;
      target.syncError = errorMsg;
      if (driveUrl) target.driveUrl = driveUrl;
      this.persistLocalRecords(records);
    }
  }

  async syncPendingRecords() {
    if (!this.gasUrl || !navigator.onLine) return;

    const records = this.getLocalRecords();
    const pendingRecords = records.filter(r => r.status === 'pending');

    for (const record of pendingRecords) {
      try {
        // 本地不保存龐大的 pdfBase64，離線補傳時即時重新產生 PDF
        let pdfBase64 = record.pdfBase64 || '';
        if (!pdfBase64 && window.NalbuphinePdfGenerator && record.data) {
          try {
            pdfBase64 = await window.NalbuphinePdfGenerator.getPdfBase64(record.data);
          } catch (pdfErr) {
            console.warn('補傳前重新產生 PDF 失敗:', record.id, pdfErr);
          }
        }
        const res = await this.uploadToGas({ ...record, pdfBase64 });
        if (res && res.result === 'success') {
          this.updateLocalRecordStatus(record.id, 'synced', '', res.driveUrl);
        }
      } catch (err) {
        console.error('Auto sync record failed:', record.id, err);
      }
    }
  }
}

window.GoogleSyncManager = GoogleSyncManager;
