import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import mysql from 'mysql2/promise';

const dir=process.argv[2];
const url=process.env.PROD_IMPORT_URL;
if(!dir||!url)throw new Error('usage: PROD_IMPORT_URL=... node scripts/migration/add-reconciliation-inserts.mjs <export-dir>');
const target=new URL(url);
const skip=new Set(['sessions']);
const order=['profiles','categories','suppliers','coupons','shipping_rates','products','product_colors','product_sizes','supplier_products','carts','cart_items','wishlists','orders','order_items','purchases','purchase_items','admin_audit_log','meta_event_outbox','sku_backup_products','sku_backup_order_items'];

async function readRows(table){const rows=[];const rl=readline.createInterface({input:fs.createReadStream(path.join(dir,`${table}.jsonl`),'utf8'),crlfDelay:Infinity});for await(const line of rl)if(line.trim())rows.push(JSON.parse(line));return rows}
function canonical(v){if(v===null||v===undefined)return null;if(typeof v==='object')return JSON.stringify(v,Object.keys(v).sort());return String(v)}

const conn=await mysql.createConnection({uri:url,charset:'utf8mb4',timezone:'Z',dateStrings:true,decimalNumbers:false,supportBigNumbers:true,bigNumberStrings:true,connectTimeout:20000});
await conn.query("SET time_zone = '+00:00'");await conn.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION,ERROR_FOR_DIVISION_BY_ZERO'");await conn.query("SET SESSION transaction_isolation = 'READ-COMMITTED'");
await conn.query('SET FOREIGN_KEY_CHECKS = 0');
const [identity]=await conn.query('SELECT DATABASE() db,CURRENT_USER() user,VERSION() ver');if(identity[0].db!==decodeURIComponent(target.pathname.slice(1)))throw new Error('Database identity mismatch');
let ok=true,totalInserted=0,totals={};
try{
  await conn.query('START TRANSACTION');
  for(const table of order){
    if(skip.has(table)){totals[table]={inserted:0,skipped:0};continue}
    const source=await readRows(table);
    const [pkRows]=await conn.query("SELECT COLUMN_NAME c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND CONSTRAINT_NAME='PRIMARY' ORDER BY ORDINAL_POSITION",[table]);
    const pk=pkRows.map(r=>r.c);
    const [columnRows]=await conn.query("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",[table]);
    const columns=columnRows.map(r=>r.c);
    const [targetRows]=await conn.query(`SELECT * FROM \`${table}\``);
    const key=(row)=>pk.length?pk.map(k=>canonical(row[k])).join('|'):JSON.stringify(columns.map(c=>[c,canonical(row[c])]));
    const existing=new Set(targetRows.map(r=>key(r)));
    const missing=source.filter(r=>!existing.has(key(r)));
    if(!missing.length){totals[table]={inserted:0,skipped:source.length};continue}
    let inserted=0;
    for(let i=0;i<missing.length;i+=500){
      const batch=missing.slice(i,i+500);
      const firstColumns=Object.keys(batch[0]).filter(c=>columns.includes(c));
      const values=batch.map(row=>firstColumns.map(c=>row[c]===undefined?null:(Array.isArray(row[c])||typeof row[c]==='object'?JSON.stringify(row[c]):row[c])));
      const [result]=await conn.query(`INSERT IGNORE INTO \`${table}\` (${firstColumns.map(c=>`\`${c}\``).join(',')}) VALUES ?`,[values]);
      inserted+=Number(result.affectedRows||0);
    }
    totals[table]={inserted,skipped:source.length-missing.length};totalInserted+=inserted;
  }
  await conn.query('COMMIT');
}catch(e){await conn.query('ROLLBACK').catch(()=>{});ok=false;console.error('RECONCILIATION INSERT FAILED: '+(e.code||e.message||e));}
finally{await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(()=>{})}
await conn.end();
console.log(JSON.stringify({database:identity[0].db,result:ok?'COMMITTED':'ROLLBACK',totalInserted,totals,skippedTables:['sessions']},null,2));process.exit(ok?0:1);
