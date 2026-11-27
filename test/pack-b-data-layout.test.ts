import "./pack-b-isolation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {DATA_FOLDERS} from "../server/data-layout.ts";
import {INTERNAL_DATA_ENTRIES} from "../server/project-folders.ts";
test("Every server data-root writer directory is reserved for app storage",()=>{
 const files=[];const walk=d=>{for(const e of readdirSync(d,{withFileTypes:true})){const p=join(d,e.name);if(e.isDirectory())walk(p);else if(/\.(ts|js)$/.test(e.name))files.push(p);}};walk('server');
 const found=new Set();
 for(const file of files){const source=readFileSync(file,'utf8');
 for(const match of source.matchAll(/DATA_FOLDERS\.(\w+)/g)){const name=DATA_FOLDERS[match[1]];assert.ok(name,file+': unknown storage constant '+match[0]);found.add(name);assert.ok(INTERNAL_DATA_ENTRIES.includes(name),file+': missing reserved '+name);}
 for(const match of source.matchAll(/join\((?:dataRoot|resolve\(dataRoot\)|options\.dataRoot), "([^"]+)"/g)){if(match[1]==='example-project'||match[1].endsWith('.json'))continue;found.add(match[1]);assert.ok(INTERNAL_DATA_ENTRIES.includes(match[1]),file+': missing data-root entry '+match[1]);}
 }
 assert.deepEqual([...found].sort(),Object.values(DATA_FOLDERS).sort(),"every declared writer directory was FOUND in server callers");
});
