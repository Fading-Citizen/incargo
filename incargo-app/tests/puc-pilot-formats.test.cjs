'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const f=require('../../logistica-1.0.0/incargo-puc-formats.js');
test('Semántica CSV resolves exact codes and quote delimiters, rejects ambiguity and duplicates',()=>{
 assert.deepEqual(f.parsePucCsv('ID;NOMBRE;NATURALEZA\r\n74050501;"Cargue; y descargue";Débito\r\n23350501;Por pagar;Crédito'),[
 {code:'74050501',name:'Cargue; y descargue',nature:'D'},{code:'23350501',name:'Por pagar',nature:'C'}]);
 assert.throws(()=>f.parsePucCsv('ID,CÓDIGO,NOMBRE,NATURALEZA\n1,1,Name,D'),/columnas/);
 assert.throws(()=>f.parsePucCsv('ID,NOMBRE,NATURALEZA\n7,Costos,D\n7,Pasivo,C'),/repetido/);
 assert.throws(()=>f.parsePucCsv('ID,NOMBRE,NATURALEZA\n7,"abierto,D'),/comillas/);
});
test('values are exact and unambiguous; CSV export cannot launch spreadsheet formulas',()=>{
 assert.equal(f.cents('25000,50'),'2500050');assert.equal(f.cents('9.90'),'990');assert.equal(f.cents('0.01'),'1');
 for(const bad of ['1.500.000','0','-5','1e3','9,50.3',' ','1.234'])assert.equal(f.cents(bad),null);
 const body=f.toCsv(['test'],[['=WEBSERVICE("x")'],['+2+2'],['@foo'],['Gasto']]);
 assert.match(body,/"'=WEBSERVICE/);assert.match(body,/"'\+2\+2"/);assert.match(body,/"'@foo"/);
});
