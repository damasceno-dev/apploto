// Deterministic loopback stand-in for the two external holiday sources, used only by the owned
// end-to-end API through its ExternalHolidaySources base-URL configuration. Nager.Date answers a
// fixed set of national rows; BrasilAPI is a permanent outage, so a single-source request shows the
// API's own 502 while the composite source still succeeds. The public services are never called.
import { createServer } from 'node:http';

const rows = (year) =>
  [
    ['04-21', 'Tiradentes'],
    ['09-07', 'Independência do Brasil'],
    ['11-15', 'Proclamação da República'],
  ].map(([day, name]) => ({
    date: `${year}-${day}`,
    localName: name,
    name,
    countryCode: 'BR',
    fixed: true,
    global: true,
    counties: null,
    launchYear: null,
    types: ['Public'],
  }));

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) throw new Error('Use <loopback-port>.');
createServer((request, response) => {
  const year = /^\/nager\/api\/v3\/PublicHolidays\/(\d{4})\/BR$/.exec(request.url ?? '')?.[1];
  response.writeHead(year ? 200 : 503, { 'content-type': 'application/json' });
  response.end(JSON.stringify(year ? rows(year) : { message: 'synthetic outage' }));
}).listen(port, '127.0.0.1');
