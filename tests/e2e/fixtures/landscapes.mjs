import { execFileSync } from 'node:child_process';

// Original illustrations for the local demo. Draw once in a blank Firefox tab.
function landscape(index) {
  const palette = [
    '278c99 ffe7aa fff5ce ee925c c85744 8a3741 482c43 21263b',
    '51478c ffab85 fff1cf c96580 984675 633d6b 35325d 191d40',
    '438ba3 f7e3ab fffadc 86b8b2 57989a 2a727e 155366 123548',
    '18214d 9c96cc ffe5aa 796697 514e83 323d74 202954 0e1738',
  ][index].split(' ').map(hex => '#' + hex);
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 540;
  const ctx = canvas.getContext('2d');
  const sky = ctx.createLinearGradient(0, 0, 0, 340);
  sky.addColorStop(0, palette[0]);
  sky.addColorStop(1, palette[1]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 900, 540);
  ctx.fillStyle = palette[2];
  ctx.beginPath();
  ctx.arc([594, 340, 465, 665][index], 166, index === 3 ? 39 : 82, 0, 2 * Math.PI);
  ctx.fill();
  for (let i = 0; i < 6; i++) {
    const x = 225 + i * 27 + index * 36;
    const y = 110 + 18 * Math.sin(i);
    ctx.strokeStyle = palette[6];
    ctx.beginPath();
    ctx.moveTo(x - 9, y - 5);
    ctx.quadraticCurveTo(x, y - 4, x, y);
    ctx.quadraticCurveTo(x + 2, y - 6, x + 10, y - 8);
    ctx.stroke();
  }
  for (let layer = 0; layer < 5; layer++) {
    ctx.fillStyle = palette[layer + 3];
    ctx.beginPath();
    ctx.moveTo(0, 540);
    for (let x = 0; x <= 900; x++) {
      const t = x + index * 249 + layer * 180;
      const y = 207 + layer * 64 + 58 * Math.sin(t / 123) + 22 * Math.cos(t / 54)
        + 6 * Math.sin(t / 13) + 2 * Math.sin(t / 3);
      ctx.lineTo(x, y);
      if (layer >= 3 && x % 9 === 0) {
        const h = (layer - 2) * (18 + 13 * Math.sin(t * 67) + 8 * Math.cos(t));
        ctx.lineTo(x + 6, y - h);
        ctx.lineTo(x + 12, y + 4);
      }
    }
    ctx.lineTo(900, 540);
    ctx.fill();
  }
  return canvas.toDataURL().split(',')[1];
}

export async function buildGallery(page, files) {
  const titles = ['Copper Ridge', 'Evening Mist', 'Blue Valley', 'Moonrise'];
  const paths = titles.map(title => '/' + title.toLowerCase().replace(' ', '-') + '.png');
  for (const [i, path] of paths.entries()) {
    files.set(path, { type: 'image/png', body: Buffer.from(await page.evaluate(landscape, i), 'base64') });
  }
  const body = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-vf',
    'zoompan=z=min(zoom+0.0015\\,1.18):d=120:s=900x540:fps=15', '-pix_fmt', 'yuv420p',
    '-c:v', 'libvpx', '-b:v', '2M', '-threads', '2', '-deadline', 'realtime', '-f', 'webm', 'pipe:1'],
  { maxBuffer: 4000000, input: files.get(paths[2]).body });
  files.set('/valley.webm', { type: 'video/webm', body });
  const html = markup => ({ type: 'text/html; charset=utf-8', body: Buffer.from(markup) });
  files.set('/album.html', html(titles.map((title, i) =>
    `<li><a href="${paths[i]}">${title}</a></li>`).join('')));
  files.set('/gallery', html(`<!doctype html><title>High Country</title>
    <style>
      body{margin:52px 72px;background:#faf9f5;color:#18323a;font:16px sans-serif}
      header{border-bottom:1px solid #bbc3bd;padding-bottom:22px;letter-spacing:3px;font-size:13px}
      h1{font:normal 56px Georgia,serif;margin:38px 0 30px}
      main{display:grid;grid-template-columns:repeat(3,1fr);gap:34px 26px}
      a{color:inherit;text-decoration:none;font-weight:bold}
      img{display:block;width:100%;border-radius:8px;margin-bottom:14px}
      a:hover img{outline:3px solid #218386;outline-offset:4px}
      span{float:right;color:#456a70;font-weight:normal}
    </style>
    <header id="outside"><span>COLLECTION 04</span>FIELD NOTES &nbsp; / &nbsp; LANDSCAPES</header>
    <h1>High Country</h1><main>
    ${[...titles, 'The ridge collection', 'Into the valley'].map((title, i) =>
      `<a id="item${i}" href="${paths[i] ?? (i === 4 ? '/album.html' : '/valley.webm')}" title="${title}">
       <img alt="${title}" src="${paths[[0,1,2,3,1,2][i]]}?thumb"><span>${i < 4 ? 'Print' : i === 4 ? '4 images' : 'Film'}</span>${title}</a>`).join('')}
    </main>`));
}
