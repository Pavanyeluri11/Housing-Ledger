/*
 * HousingLedger offline evidence-pack verifier: page script.
 *
 * LICENCE: TODO (owner decision, DECISIONS.md D18).
 *
 * Reads the pack the user picks (a ZIP, or the files of an unzipped pack)
 * with FileReader-style APIs only. Nothing is uploaded or fetched: the
 * page's Content-Security-Policy blocks every network request.
 * Pack contents are untrusted, so results are written with textContent only.
 */
/* global verifyPack, readZip */

(function () {
  var zipInput = document.getElementById('zip');
  var folderInput = document.getElementById('folder');
  var out = document.getElementById('result');

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function show(report) {
    out.replaceChildren();
    var banner = el('div', report.ok ? 'banner ok' : 'banner bad');
    banner.appendChild(el('p', 'banner-title', report.ok ? 'Pack verified: nothing has been changed' : 'Pack NOT verified: something has been changed or is missing'));
    if (report.info && report.info.caseId) {
      banner.appendChild(el('p', null, 'Case ' + (report.info.caseRef || '') + ' (' + report.info.caseId + '), pack generated ' + (report.info.generatedAt || 'unknown') + '.'));
    }
    if (!report.ok) banner.appendChild(el('p', null, 'First problem: ' + report.failures[0]));
    out.appendChild(banner);

    var list = el('ul', 'checks');
    report.checks.forEach(function (c) {
      var li = el('li', c.ok ? 'pass' : 'fail');
      li.appendChild(el('strong', null, (c.ok ? 'PASS  ' : 'FAIL  ') + c.name + ': '));
      li.appendChild(document.createTextNode(c.detail));
      list.appendChild(li);
    });
    out.appendChild(list);

    if (report.warnings.length) {
      out.appendChild(el('h2', null, 'Notes'));
      var notes = el('ul', 'notes');
      report.warnings.forEach(function (w) {
        notes.appendChild(el('li', null, w));
      });
      out.appendChild(notes);
    }
  }

  function showError(message) {
    out.replaceChildren();
    var banner = el('div', 'banner bad');
    banner.appendChild(el('p', 'banner-title', 'Could not check this pack'));
    banner.appendChild(el('p', null, message));
    out.appendChild(banner);
  }

  async function run(getFiles) {
    out.replaceChildren(el('p', null, 'Checking...'));
    try {
      show(await verifyPack(await getFiles()));
    } catch (err) {
      showError(err && err.message ? err.message : String(err));
    }
  }

  zipInput.addEventListener('change', function () {
    var file = zipInput.files && zipInput.files[0];
    if (!file) return;
    run(async function () {
      return readZip(new Uint8Array(await file.arrayBuffer()));
    });
  });

  folderInput.addEventListener('change', function () {
    var picked = Array.prototype.slice.call(folderInput.files || []);
    if (!picked.length) return;
    run(async function () {
      var files = new Map();
      for (var i = 0; i < picked.length; i++) {
        var f = picked[i];
        files.set(f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer()));
      }
      return files;
    });
  });

  if (!window.crypto || !window.crypto.subtle) {
    showError('This browser does not provide WebCrypto here. Open the file in a current version of Chrome, Edge, Firefox or Safari.');
  }
})();
