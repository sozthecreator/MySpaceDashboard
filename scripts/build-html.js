// Wraps src/dashboard.html in a full page with a Content Security Policy and writes app/index.html.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const body = fs.readFileSync(path.join(root, 'src', 'dashboard.html'), 'utf8');

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src https://api.open-meteo.com https://geocoding-api.open-meteo.com",
  "frame-src https:",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
</head>
<body>
${body}
</body>
</html>
`;

fs.writeFileSync(path.join(root, 'app', 'index.html'), html);
console.log('built app/index.html');
