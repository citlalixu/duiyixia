'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

// Exercise the exact code distributed in the standalone HTML.
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const [, source] = html.match(/<script id="engine">([\s\S]*?)<\/script>/);
const {parse, columns, suggestKey, compare, filter, serialize} =
  vm.runInNewContext(source + '\nSheetDiff');
const oldTable = parse('品名\tID\t库存\n小号\t001\t10\n中号\t002\t15\n大号\t003\t22');
const newTable = parse('ID,库存,品名\r\n003,22,大号\r\n001,50,小号\r\n004,15,加大');
const result = compare(oldTable, newTable, 'ID', true);

test('匹配列优先使用编号，移动行列不产生误报', () => {
  assert.equal(suggestKey(columns(oldTable, newTable).common), 'ID');
  assert.deepEqual({...result.counts}, {changed:1, added:1, removed:1, same:1, diff:3});
  assert.equal(filter(result.rows, 'same')[0].before[0], '003');
  assert.equal(filter(result.rows, 'changed')[0].changed.join(), '2');
});
test('筛选会搜索旧值和新值，并保留前导零', () => {
  for (const term of ['10', '50', '001', '小号']) {
    assert.equal(filter(result.rows, 'diff', term)[0].after[0], '001');
  }
  assert.equal(filter(result.rows, 'diff','003').length, 0);
  assert.equal(filter(result.rows, 'diff').length, 3);
});
test('CSV 允许 BOM、双引号、逗号和单元格内换行', () => {
  const data = parse('\uFEFFID,说明\r\n03,"红,蓝""绿""\r\n下一行"\r\n');
  assert.equal(data.records[0].cells[1], '红,蓝"绿"\n下一行');
  assert.equal(parse('编号;说明\n3;"a;b"').records[0].cells[1], 'a;b');
  assert.equal(parse('编号\t备注\n4\t"a\tb"').records[0].cells[1], 'a\tb');
});
test('首尾空格开关适用于编号和普通字段', () => {
  const a = parse('ID,数值\n1, 2 ');
  const b = parse('ID,数值\n1,2');
  assert.equal(compare(a, b, 'ID', false).counts.changed, 1);
  assert.equal(compare(a, b, 'ID', true).counts.same, 1);
  assert.equal(compare(a, parse('ID,数值\n 1,2'), 'ID', true).counts.same, 1);
  assert.equal(compare(a, parse('ID,数值\n1,2.0'), 'ID', true).counts.changed, 1);
});
test('重复与空编号会报错，编号行数对应预览', () => {
  const dup = parse('ID,x\na,1\n\n a ,2');
  assert.throws(() => compare(dup, newTable, 'ID', true), /旧表数据第 1 行和第 2 行/);
  assert.throws(() => compare(oldTable, parse('ID,x\n,1'), 'ID', true), /新表数据第 1 行/);
});
test('明确指出无效输入，避免错误匹配', () => {
  assert.throws(() => parse(' '), /粘贴/);
  assert.throws(() => parse('ID,ID'), /重复/);
  assert.throws(() => parse('ID,'), /缺少表头/);
  assert.throws(() => parse('ID,x\n1'), /第 2 行/);
  assert.throws(() => parse('ID,x\n1,"abc'), /未闭合/);
  assert.throws(() => compare(oldTable,parse('名称\nx'),'ID',true), /相同的列名/);
});
test('列名不一致时只比较共有列，列出双方独有列', () => {
  const view = compare(parse('ID,X,A\na,1,2'),parse('X,B,ID\n1,4,a'),'ID',false);
  assert.equal(view.oldOnly.join(),'A');
  assert.equal(view.newOnly.join(),'B');
  assert.equal(view.counts.same,1);
});
test('单列名单和只有表头的空表也可对比', () => {
  const data = compare(parse('学号\n01\n02'),parse('学号'),'学号',true);
  assert.equal(data.counts.removed,2);
  assert.equal(data.counts.diff,2);
});
test('导出每个字段的新旧值，正确处理引号、换行和公式样式的文本', () => {
  const report = compare(parse('ID,说明\n001,"红,蓝""白""\n绿"'),parse('ID,说明\n001,=1+2'),'ID',true);
  for (const sep of [',','\t']) {
    const output = parse(serialize(report.headers, report.rows, sep),sep);
    assert.deepEqual([...output.records[0].cells],['修改','001','说明','红,蓝"白"\n绿',"'=1+2"]);
  }
});
test('只序列化筛选后的记录，新增和删除的空侧保持空白', () => {
  const selected = filter(result.rows,'added');
  const row = parse(serialize(result.headers,selected)).records[0];
  assert.deepEqual([...row.cells],['新增','004','','','加大','','15']);
  const removed = parse(serialize(result.headers,filter(result.rows,'removed'))).records[0];
  assert.deepEqual([...removed.cells],['删除','002','','中号','','15','']);
});
test('一万行倒序，仅一条记录修改', () => {
  const rows = Array.from({length:10000},(_,i)=>[i,'item'+i]);
  const a = parse('ID,item\n'+rows.join('\n'));
  rows.reverse()[86][1]='new';
  const b = parse('ID,item\n'+rows.join('\n'));
  const view=compare(a,b,'ID',true);
  assert.equal(view.counts.same,9999);
  assert.equal(view.counts.diff,1);
  assert.equal(filter(view.rows,'changed')[0].after[0],'9913');
});

test('随附订单样例中的两张表交换了行列顺序，预期两改一增一删', () => {
  const read = name => parse(readFileSync(join(__dirname, '..', 'examples', name), 'utf8'));
  const before = read('orders-before.csv');
  const after = read('orders-after.csv');
  const key = suggestKey(columns(before, after).common);
  assert.equal(key, '订单号');
  const view = compare(before, after, key, true);
  assert.deepEqual({...view.counts}, {changed:2, added:1, removed:1, same:3, diff:4});
  const ids = type => filter(view.rows, type).map(row => (row.after || row.before)[0]).sort().join(',');
  assert.equal(ids('added'), 'DD-007');
  assert.equal(ids('removed'), 'DD-001');
  assert.equal(ids('changed'), 'DD-002,DD-003');
  assert.equal(ids('same'), 'DD-004,DD-005,DD-006');
  assert.throws(() => compare(before, after, '商品', true), /重复值/);
});
