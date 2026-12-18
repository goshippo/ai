'use strict';

// Skill guidance that cost money, bought the wrong thing, or sent an assistant
// the wrong way (AI-762). Each test names the mistake it guards against. They
// read the canonical skills, and the last group reads everything generated from
// them, so a stale copy in a provider bundle fails too.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const skill = (name) => read(`skills/${name}/SKILL.md`);
const ref = (name) => read(`skills/shippo/references/${name}.md`);
const CATALOG = new Set(JSON.parse(read('tools/mcp-catalog.json')));

const walk = (dir, keep) => {
  const out = [];
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(rel, keep));
    else if (keep(rel)) out.push(rel);
  }
  return out;
};
const isText = (p) => /\.(md|template)$/.test(p);

// Skills that explain the four tools in their own words.
const OWN_WORDING = ['shippo-best-practices', 'upgrade-shippo', 'shippo-support-ticket'];
const OPERATION_SKILLS = fs
  .readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', e.name, 'SKILL.md')))
  .map((e) => e.name)
  .filter((name) => !OWN_WORDING.includes(name));

// The section of a skill under one heading, up to the next heading of the same or a higher level.
const section = (text, heading) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.replace(/^#+\s*/, '') === heading && l.startsWith('#'));
  assert.notEqual(start, -1, `no heading "${heading}"`);
  const level = lines[start].match(/^#+/)[0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#+\s/.test(l) && l.match(/^#+/)[0].length <= level);
  return rest.slice(0, end === -1 ? rest.length : end).join('\n');
};

// --- how an operation is run ------------------------------------------------

test('each skill that names operations says they are run through the execute tools, by exact name', () => {
  assert.ok(OPERATION_SKILLS.length >= 6, OPERATION_SKILLS.join(', '));
  for (const name of OPERATION_SKILLS) {
    const lines = skill(name).split('\n');
    const found = lines.filter((l) => l.startsWith('The operation names in this skill (such as `'));
    assert.equal(found.length, 1, `${name}: the paragraph appears ${found.length} times`);
    const para = found[0];
    const example = para.match(/such as `([A-Za-z]+)`/)[1];
    assert.ok(CATALOG.has(example), `${name}: example operation ${example} is not in the catalog`);
    for (const tool of ['shippo_read_execute_tool', 'shippo_write_execute_tool', 'shippo_describe_tool', 'shippo_list_tools']) {
      assert.ok(para.includes(`\`${tool}\``), `${name}: ${tool}`);
    }
    // A keyword search is not the whole catalog: the mistake that made an assistant refuse a tracking lookup.
    assert.match(para, /returns only the operations whose text matches the words, not everything Shippo offers/, name);
    assert.match(para, /\) are not tools you call directly\. Run an operation by passing its exact name to/, name);
    // It sits directly after the paragraph on missing tools, before the first workflow.
    const at = lines.indexOf(para);
    assert.equal(lines[at - 1], '', name);
    assert.ok(lines[at - 2].startsWith('If you need a Shippo tool and cannot find one'), `${name}: not after the missing-tools paragraph`);
  }
});

test('the support ticket skill looks operations up by name and does not search for "support"', () => {
  const s = skill('shippo-support-ticket');
  assert.match(s, /Look each one up by that name with\s+`shippo_describe_tool`/);
  assert.match(s, /Do not search the operation list for words like\s+"support" or "ticket"/);
});

test('the discovery pattern says a query returns only matching operations', () => {
  assert.match(skill('shippo-best-practices'), /with no arguments it lists every operation; a `query` returns only the operations whose text matches/);
  assert.match(skill('upgrade-shippo'), /`shippo_list_tools` \(with no arguments, so nothing is filtered out\)/);
});

// --- money ------------------------------------------------------------------

test('a label format is sent only when the user asks for one', () => {
  const s = skill('label-purchase');
  assert.match(s, /Add `label_file_type` only if the user asked for a format/);
  assert.match(s, /If you leave it out, Shippo uses the default label format saved in the account's label settings/);
  for (const p of walk('skills', isText)) {
    const t = read(p);
    for (const stale of ['Default to `PDF_4x6`', '(default `PDF_4x6`)', 'When in doubt, use `PDF_4x6`', 'Labels default to `PDF_4x6`', 'Shippo will fall back to a supported one']) {
      assert.ok(!t.includes(stale), `${p}: "${stale}"`);
    }
  }
});

test('the domestic label flow puts the USPS sender phone and email on the shipment', () => {
  const step = section(skill('label-purchase'), 'Domestic Label')
    .split('\n')
    .find((l) => l.includes('Call `CreateShipment`'));
  assert.ok(step, 'no CreateShipment step');
  assert.match(step, /sender's `phone` and `email` in `address_from`: USPS needs both to buy the label/);
});

test('tracking a package bought outside Shippo is announced as billable before the lookup', () => {
  const t = section(skill('tracking'), 'Track by Number');
  const billable = t.indexOf('billable');
  const call = t.indexOf('call `GetTrack`');
  assert.ok(billable !== -1 && call !== -1 && billable < call, 'tracking: the notice must come before the call');
  assert.match(t, /get their go-ahead first/);
  assert.match(section(skill('tracking'), 'Quick Reference'), /billable to track: say so and get a go-ahead first/);

  const s = skill('shippo-support-ticket');
  assert.ok(s.indexOf('billable') !== -1 && s.indexOf('billable') < s.indexOf('call `GetTrack`'), 'support ticket: the notice must come before the call');
  // No amount is quoted anywhere: the price is not in the docs the skills are checked against.
  for (const name of ['tracking', 'shippo-support-ticket']) {
    const para = skill(name).split('\n').filter((l) => l.includes('billable')).join(' ');
    assert.doesNotMatch(para, /\$\s?\d|\d+\s?cents/, name);
  }
});

test('a batch purchase gate never asks for a total the batch cannot give', () => {
  const s = skill('batch-shipping');
  assert.match(s, /The batch itself carries no prices/);
  assert.match(s, /Otherwise say that no total is available before purchase/);
  for (const p of walk('skills', isText)) {
    assert.doesNotMatch(read(p), /estimated total cost/i, p);
  }
});

test('a refund is confirmed from the transaction status, not from an unfiltered refund list', () => {
  const s = skill('label-purchase');
  assert.match(s, /a `status` of `REFUNDPENDING` or `REFUNDED` means it does/);
  assert.ok(!s.includes('look in `ListRefunds`'));
  assert.ok(!ref('error-reference').includes('`GetTransaction` and `ListRefunds` for `CreateRefund`'));
  const ticket = skill('shippo-support-ticket');
  assert.match(ticket, /Do not page through `ListRefunds` for this/);
  // A request refused at once never changes the label's status, so a clean status does not prove that nobody asked.
  assert.match(ticket, /It does not rule out a request that was refused at once/);
  assert.doesNotMatch(ticket, /any other status means none has been\s+requested/);
  assert.doesNotMatch(ticket, /already shows whether a refund was\s+requested/);
  assert.match(ticket, /"none in progress"/);
  // Only a transaction is a bought label; a shipment alone is a rate request.
  assert.match(ticket, /A transaction ID means the label was bought through Shippo\./);
  assert.doesNotMatch(ticket, /transaction or shipment ID means/);
  assert.match(ticket, /within 90\s+days from the day the label was purchased/);
});

// --- wrong numbers and wrong refusals ---------------------------------------

test('the USPS dimensional weight divisor is 139, over one cubic foot', () => {
  // USPS Domestic Mail Manual 223.1.4.2 and 283.1.4.2, marked 7-12-26: "divide the result by 139"
  // when the volume is over 1,728 cubic inches. It was 166 before 12 July 2026, and older pages
  // and samples still say so. Check the manual, not a sample, before changing this.
  const row = ref('rate-shopping-guide')
    .split('\n')
    .find((l) => l.startsWith('| USPS |'));
  assert.ok(row, 'no USPS row');
  assert.ok(row.includes('139') && row.includes('1,728') && !row.includes('166'), row);
  assert.match(ref('carrier-guide'), /USPS also uses 139, but only for parcels over 1 cubic foot/);
});

test('tracking number shapes are hints, never a reason to refuse a number', () => {
  for (const name of ['carrier-guide', 'error-reference']) {
    const t = ref(name);
    assert.match(t, /not a validity test/, name);
    assert.ok(t.includes('EB000098472US'), `${name}: the international example`);
    assert.doesNotMatch(t, /20-22 digits|often 20 to 22/, name);
  }
  assert.match(section(skill('tracking'), 'Track by Number'), /never refuse or change a number because it does not match one/);
});

test('a spending history analysis is bounded, paged and says what it covered', () => {
  const s = section(skill('shipping-analysis'), 'Historical Cost Optimization');
  for (const word of ['`object_created_gte`', '`results`', '`page`', '`next`']) {
    assert.ok(s.includes(word), word);
  }
  assert.match(s, /Always tell the user how many transactions and shipments the analysis is based on/);
  assert.match(skill('shipping-analysis'), /`ListCarrierAccounts` with `results` set to 100/);
});

test('rate comparison uses CreateShipment, and CreateLiveRate is only for a checkout', () => {
  const s = skill('rate-shopping');
  assert.match(section(s, 'Get Rates for a Shipment'), /To compare carrier rates for a package, always use `CreateShipment`/);
  const checkout = section(s, 'Checkout Rates (Line Items)');
  // WHEN to use it, not only what it is: an assistant asked for rates in a chat is not setting up a checkout.
  assert.match(checkout, /Use `CreateLiveRate` only when the user is setting up or testing the shipping prices their own online store shows at checkout/);
  assert.match(checkout, /Never use it to get, compare or quote rates for a package: that is `CreateShipment`/);
  assert.match(checkout, /nothing a label can be bought from/);
  assert.match(checkout, /check with `ListServiceGroups` first/);
  for (const field of ['`quantity`', '`total_price`', '`currency`', '`weight`', '`weight_unit`']) {
    assert.ok(checkout.includes(field), field);
  }
  assert.ok(!s.includes('Call `CreateLiveRate` instead of `CreateShipment`'));
});

test('an international quote certifies the customs declaration, and never sends certify false', () => {
  // The API refuses a declaration unless `certify` is true, and through the hosted MCP the
  // refusal has no reason attached. The skill that builds a quote has to say so itself.
  const intl = section(skill('rate-shopping'), 'International Rates');
  assert.match(intl, /must carry `certify: true` and `certify_signer`/);
  assert.match(intl, /confirm with the user that the customs details are accurate and whose name certifies them/);
  assert.match(intl, /Never send `certify: false`/);
  assert.ok(intl.indexOf('confirm with the user') < intl.indexOf('then send `certify: true`'), 'the confirmation comes before the call');
  const row = ref('customs-guide').split('\n').find((l) => l.startsWith('| `certify` |'));
  assert.match(row, /Must be `true`/);
  assert.match(row, /sent with `false`, or without it, is refused/);
  assert.match(ref('error-reference'), /check `certify` first: the request is refused unless it is `true`, and with `false`/);
  // The purchase flow already said it; it must keep saying it.
  assert.match(skill('label-purchase'), /certify: true, certify_signer/);
});

test('a rate from an international shipment without a declaration is never bought as is', () => {
  // A quote now comes from a shipment with no customs declaration. Buying one of its rates as is
  // could give a label with no customs data, so the existing-rate path sends the purchase back
  // through International Label.
  const s = section(skill('label-purchase'), 'Label from Existing Rate');
  assert.match(s, /If the shipment is international and its `customs_declaration` is empty, don't buy this rate\./);
  assert.match(s, /Follow International Label to create the shipment again with a declaration\./);
  assert.ok(s.indexOf('`GetShipment`') < s.indexOf('`customs_declaration` is empty'), 'the shipment is read before it is checked');
});

test('an international quote comes at once, without a declaration, and is never a guess', () => {
  // Asking for the customs details before any rate call left users without a live quote, and
  // sometimes with a price made up from general knowledge. Most carriers quote without a
  // declaration; the declaration, confirmed by the user, comes before buying.
  const intl = section(skill('rate-shopping'), 'International Rates');
  assert.match(intl, /To quote, call `CreateShipment` right away without a customs declaration/);
  assert.match(intl, /if a carrier the user would expect is missing, it may need the customs details to quote/);
  assert.match(intl, /Never give a price from general knowledge instead of calling Shippo/);
  assert.ok(intl.indexOf('To quote, call `CreateShipment` right away') < intl.indexOf('confirm with the user'), 'the quote comes before the customs questions');
  assert.match(intl, /Before buying, or to add that carrier's rates, create the shipment again with a customs declaration/);
  assert.doesNotMatch(intl, /For international shipments, include a customs declaration in the `CreateShipment` call/);
});

// --- the support ticket -----------------------------------------------------

test('the support ticket never invents the current time or a first carrier scan', () => {
  const s = skill('shippo-support-ticket');
  assert.match(s, /\*\*Where "now" comes from\.\*\*/);
  assert.match(s, /never fill in a made-up time such as midnight/);
  assert.match(s, /"generated_at": "<ISO8601 UTC, or null without the current time>"/);
  assert.match(s, /None yet \(label created only\)/);
  assert.match(s, /a label-created or pre-transit event is never the first carrier scan/);
});

test('the support ticket says where it goes and promises no routing', () => {
  const s = skill('shippo-support-ticket');
  // Compare the host of each link exactly: a substring test would also pass for a look-alike address.
  const hosts = [...s.matchAll(/https?:\/\/[^\s)>\]"']+/g)].map((m) => new URL(m[0]).hostname);
  assert.ok(hosts.some((host) => host === 'support.goshippo.com'), `no link to the Shippo Support Portal; hosts: ${hosts.join(', ')}`);
  assert.match(s, /suggested category/);
  assert.match(s, /pasting one does not route the request anywhere/);
  assert.doesNotMatch(s, /Jira|Slack|pipeline/);
  assert.doesNotMatch(s, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, 'no email address');
});

test('the tracking webhook branch checks the two other documented causes', () => {
  const s = skill('shippo-support-ticket');
  assert.match(s, /\*\*Test webhook:\*\*/);
  assert.match(s, /\*\*Number never registered:\*\*/);
  assert.match(s, /`is_test`/);
});

// --- versions, sign-in and the response shape -------------------------------

test('integration code keeps its API version header', () => {
  const s = skill('upgrade-shippo');
  assert.doesNotMatch(s, /Don't pin anything client-side|single long-lived/);
  assert.match(s, /should keep sending its `Shippo-API-Version` header/);
  // The same rule where the skill introduces versions, not only in the audit steps.
  assert.match(s, /Integration code that calls the Shippo REST API directly .* sends it in the `Shippo-API-Version` header/);
  assert.match(s, /Through the hosted MCP you do not set a version/);
  assert.match(s, /without the header the API uses the account's default version/);
});

test('a missing tool is never answered from a web search, and a sign-in can be asked for again', () => {
  const s = ref('sign-in');
  assert.match(s, /type \*\*@Shippo\*\*/);
  // An instruction for when the tools are missing, not a claim about how any chat app behaves.
  assert.match(s, /^- If the Shippo tools are missing in this turn although the user has connected Shippo, ask them to send the request again and mention Shippo/m);
  assert.doesNotMatch(s, /Some chat apps offer/);
  assert.match(s, /Never answer a question about the user's Shippo data .* from a web search or from memory/);
  assert.match(s, /A client can still ask the user to sign in again/);
  // The error a signed-out user actually gets from the hosted server, not ones it never sends.
  assert.match(s, /"OAuth bearer rejected by Shippo"/);
  assert.doesNotMatch(s, /Token does not exist/);
  for (const p of walk('skills', isText)) {
    assert.doesNotMatch(read(p), /does not expire/, p);
  }
});

test('origin country is where the item was made, and the signer is the user\'s own name', () => {
  // Assistants filled origin_country with the ship-from country when the user never said where the item was made.
  const origin = /`origin_country` is where (the|each) item was made, not the (country it ships from|ship-from country)/;
  assert.match(skill('rate-shopping'), origin);
  assert.match(skill('rate-shopping'), /if the user has not said, ask, and do not assume the ship-from country/);
  assert.match(skill('label-purchase'), origin);
  assert.match(skill('label-purchase'), /ask if the user has not said/);
  const cg = ref('customs-guide');
  assert.match(cg, /\| `origin_country` \| string \| [^|]*where the item was made, not the country it ships from[^|]*If the user has not said, ask\. \|/);
  assert.match(cg, /Never fill `origin_country` from `sender_country`\./);
  assert.match(cg, /if the CSV has no column for where the items were made, `origin_country`/);
  assert.match(ref('tool-reference'), /`origin_country` \(string; where the item was made, not the ship-from country\)/);
  // The signer is never made up: the hosted definitions used to carry an example name.
  assert.match(skill('rate-shopping'), /use the name the user gives, and never invent one or copy an example name/);
  assert.match(cg, /\| `certify_signer` \| string \| [^|]*never invent one or copy an example name\. \|/);
});

test('fact-check corrections stay corrected', () => {
  const er = ref('error-reference');
  assert.match(er, /`REFUNDREJECTED` once a refund is under way or decided; a request refused at once leaves it unchanged/);
  assert.doesNotMatch(er, /once the refund exists/);
  const rs = skill('rate-shopping');
  assert.match(rs, /a declaration without `certify` is refused too\./i);
  assert.doesNotMatch(rs, /`certify: false` or without it, and through/);
  assert.match(rs, /`CreateLiveRate` is a different feature/);
  const si = ref('sign-in');
  assert.doesNotMatch(si, /Most clients load these skills|Most often the user has not signed in/);
  for (const p of ['skills/shippo/references/response-envelope.md', 'providers/clawhub/skills/shippo/SKILL.md.template']) {
    assert.match(read(p), /one the operation does not take is refused by name/, p);
    assert.doesNotMatch(read(p), /A rejected argument reads/, p);
  }
  // An example tracking number must pass its own USPS check digit (MOD 10).
  for (const p of walk('skills', isText)) assert.doesNotMatch(read(p), /9400111899223100001234/, p);
});

test('the response shape is the plain Shippo object, with tool errors for failures', () => {
  const s = ref('response-envelope');
  assert.match(s, /There is no wrapper around the answer/);
  assert.match(s, /`isError: true`/);
  // Most failures carry no HTTP status: the text must not present the status as the normal case.
  assert.match(s, /Usually the text is the server's own explanation/);
  assert.match(s, /Some failures carry Shippo's HTTP status/);
  // The instruction that stops repeat calls, wherever the generic line is described.
  for (const p of ['skills/shippo/references/response-envelope.md', 'skills/shippo/references/error-reference.md', 'providers/clawhub/skills/shippo/SKILL.md.template']) {
    assert.match(read(p), /Treat that line as something in the request to check, not as a reason to retry/, p);
  }
  assert.doesNotMatch(s, /When Shippo answered with an HTTP error, the text names the status/);
  assert.doesNotMatch(ref('error-reference'), /it carries the actual error detail/);
  assert.ok(ref('error-reference').includes('## Tool errors on the hosted MCP') || ref('error-reference').includes('### Tool errors on the hosted MCP'));
  // The link from one reference to the other still lands on a heading.
  assert.ok(s.includes('error-reference.md#tool-errors-on-the-hosted-mcp'));
  for (const p of walk('skills', isText)) {
    const t = read(p);
    assert.doesNotMatch(t, /Speakeasy/, p);
    assert.doesNotMatch(t, /`StatusCode` inside the envelope|Find the field whose key is NOT/, p);
  }
});

// --- everything generated from the skills -----------------------------------

test('no generated copy still carries the old guidance', () => {
  const copies = [...walk('providers', isText), ...walk('.claude-plugin', isText)].filter((p) => !p.endsWith(path.join('providers', 'README.md')));
  assert.ok(copies.length > 40, `only ${copies.length} generated files found`);
  const STALE = [
    /Speakeasy/,
    /estimated total cost/i,
    /\(default `PDF_4x6`\)/,
    /Default to `PDF_4x6`/,
    /sign-in does not expire/,
    /Don't pin anything client-side/,
    /Call `CreateLiveRate` instead of `CreateShipment`/,
    /USPS: 20-22 digits/,
    /\| USPS \| 166/,
  ];
  for (const p of copies) {
    const t = read(p);
    for (const re of STALE) {
      assert.doesNotMatch(t, re, p);
    }
  }
});
