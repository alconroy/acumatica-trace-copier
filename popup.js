function withActiveTab(fn) {
  chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
    const tab = tabs[0];
    if (!tab) return;
    fn(tab);
  });
}

function setStatus(msg) {
  document.getElementById('status').textContent = msg;
}

const redactBox = document.getElementById('redactForAi');
function readManagedPolicy(cb) {
  try {
    if (!chrome.storage || !chrome.storage.managed || typeof chrome.storage.managed.get !== 'function') {
      cb({});
      return;
    }
    chrome.storage.managed.get(['redactForAi'], data => {
      if (chrome.runtime && chrome.runtime.lastError) { cb({}); return; }
      cb(data || {});
    });
  } catch (e) {
    cb({});
  }
}

if (redactBox && chrome.storage && chrome.storage.sync) {
  readManagedPolicy(managed => {
    if (managed && managed.redactForAi === true) {
      redactBox.checked = true;
      redactBox.disabled = true;
      const labelSpan = redactBox.nextElementSibling;
      if (labelSpan) labelSpan.textContent = '🔒 Redact for AI (managed by administrator)';
      return;
    }
    chrome.storage.sync.get({ redactForAi: false }, data => {
      redactBox.checked = !!(data && data.redactForAi === true);
    });
    redactBox.addEventListener('change', () => {
      chrome.storage.sync.set({ redactForAi: redactBox.checked });
    });
  });
}

document.getElementById('copyAll').addEventListener('click', () => {
  withActiveTab(tab => {
    chrome.tabs.sendMessage(tab.id, 'copy-all-exceptions', () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not reach page. Try reloading it.');
        return;
      }
      setStatus('Done — check the page for confirmation.');
    });
  });
});

document.getElementById('copyAi').addEventListener('click', () => {
  withActiveTab(tab => {
    chrome.tabs.sendMessage(tab.id, 'copy-exceptions-ai', () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not reach page. Try reloading it.');
        return;
      }
      setStatus('Done — check the page for confirmation.');
    });
  });
});

document.getElementById('copyPerf').addEventListener('click', () => {
  withActiveTab(tab => {
    chrome.tabs.sendMessage(tab.id, 'copy-performance', () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not reach page. Try reloading it.');
        return;
      }
      setStatus('Done — check the page for confirmation.');
    });
  });
});

document.getElementById('copyPerfAi').addEventListener('click', () => {
  withActiveTab(tab => {
    chrome.tabs.sendMessage(tab.id, 'copy-performance-ai', () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not reach page. Try reloading it.');
        return;
      }
      setStatus('Done — check the page for confirmation.');
    });
  });
});

document.getElementById('exportCsv').addEventListener('click', () => {
  withActiveTab(tab => {
    chrome.tabs.sendMessage(tab.id, 'export-csv', () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not reach page. Try reloading it.');
        return;
      }
      setStatus('Done — check the page for your CSV download.');
    });
  });
});

document.getElementById('openOptions').addEventListener('click', e => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

document.getElementById('pick').addEventListener('click', () => {
  withActiveTab(tab => {
    chrome.tabs.sendMessage(tab.id, 'start-picker', () => {
      if (chrome.runtime.lastError) {
        setStatus('Could not reach page. Try reloading it.');
        return;
      }
      window.close();
    });
  });
});
