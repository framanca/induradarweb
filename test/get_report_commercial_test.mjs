import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {compileFunction} from 'node:vm';
import * as XLSX from '../supabase/functions/_shared/xlsx-0.20.3.mjs';
import {workbookFromApprovedJson} from '../site/report/engine-report.mjs';

// Exercise the exact Edge renderer without starting a server, credentials or RPCs.
const source=readFileSync(new URL('../supabase/functions/get-report/index.ts',import.meta.url),'utf8');
const start=source.indexOf('function obj('), end=source.indexOf('async function sha(');
assert.ok(start>0 && end>start);
const render=compileFunction(stripTypeScriptTypes(source.slice(start,end))+'\nreturn workbook;',
  ['XLSX','workbookFromApprovedJson'])(XLSX,workbookFromApprovedJson);
const exportBytes=payload=>Buffer.from(render({payload,report_reference:payload.report_reference,as_of:payload.metadata.as_of}));
function sheets(payload){
  const bytes=exportBytes(payload);
  assert.deepEqual(bytes,exportBytes(payload));
  const book=XLSX.read(bytes,{type:'buffer'});
  return Object.fromEntries(book.SheetNames.map(k=>[k,XLSX.utils.sheet_to_json(book.Sheets[k])]));
}
function limited(){
  return {
    metadata:{as_of:'2026-01-01'},report_reference:'IR-20260101-000000',
    scope:{geographies:[{country:'España',province:'Provincia de muestra'}]},
    executive_summary:{counts:{signal_opportunities:0},conclusion:'Sin revalidación comercial.'},
    portfolio_summary:{client_layers:{
      company_universe:[{company:'Ejemplo'}],
      signal_opportunities:[],
      monitoring_opportunity_context:[{company:'Vigilar',title:'Caso en seguimiento'}],
      retained_historical_opportunities:[{company:'Anterior',title:'Caso histórico',current_commercial_opportunity:false}],
      candidate_reviews:[{company:'Ejemplo',commercial_status:'Oportunidad formal',
        review_status:'Con señal material verificada',evidence_gap:'Sede sin acreditar',next_check:'Comprobar el papel de la sede.'}],
      pending_opportunities:[{company:'Ejemplo'}],
    }},
    opportunities:[{company:'Ejemplo',title:'Automatización',stage:'qualified',priority:'B',
      summary_neutral:'Ampliación anunciada.',probable_needs:['Sensores'],risks:['Pedido sin acreditar.'],
      evidence_bundle:[{claim:'Se anuncia una ampliación.',source_item:{canonical_url:'https://example.org/public'}}]}],
    signals:[{title:'Ampliación',status:'verified',happened_at:'2025-12-01T10:00:00Z'},{title:'Indicio',status:'raw'}],
  };
}
function prospect(){
  return {company:'Ejemplo',title:'Comprobar alcance',priority:'Alta',territorial_confidence:'Por confirmar',
    commercial_status:'En estudio',signal_count:2,score:86,next_check:'Identificar sede.'};
}
function unified(p=limited()){
  const layers=p.portfolio_summary.client_layers;
  const a={url:'https://example.org/public',title:'Nota industrial',claim:'La empresa amplía su planta.',published_at:'2025-11-06T09:00:00Z'};
  const b={url:'https://example.org/news',title:'Revista',claim:'Se anuncia una línea de acabado.'};
  p.source_index=[...p.source_index||[],{url:a.url,approved:true,title:a.title},
    {canonical_url:b.url,approved:true,title:b.title}];
  const line={title:'Ampliación',basis:'Señales verificadas',hypothesis:'Posible necesidad de sensores.',
    next_check:'Verificar el alcance.',signal_count:2,sources:[a,b]};
  const second={...line,title:'Mantenimiento',basis:'Cartera conocida',signal_count:1,
    hypothesis:'Estudiar repuestos.',sources:[a]};
  const company={company:'Ejemplo',title:'Automatización',priority:'Alta',score:83,maturity:'Pendiente de revisión',
    evidence_level:'Evidencia documental',territorial_confidence:'Por confirmar',signal_count:3,
    next_check:'Confirmar prescripción.',hypothesis:'Contrastar necesidades de control.',formal_count:1,
    lines:[line,second]};
  layers.commercial_opportunities=[company,{...company,company:'Otra',priority:'Seguimiento',score:0,formal_count:0,
    signal_count:0,lines:[{...line,title:'Ampliación',basis:'Indicio pendiente',signal_count:0,sources:[b]}]}];
  layers.company_universe.push({company:'Otra',sites:[],source_refs:[],request_fit:{status:'pending'}});
  return p;
}
function nativeReport(){
  return JSON.parse(readFileSync(new URL('./fixtures/research-engine-approved.json',import.meta.url),'utf8'));
}
function approve(p){
  Object.assign(p.metadata.research_engine.approval,{native_release_accepted:true,production_publication_authorized:true});
}

test('known cards, monitoring, history, reviews and documentary signals survive an empty ranking',()=>{
  const p=limited(), original=structuredClone(p);
  const w=sheets(p), count=Object.fromEntries(w.Resumen.map(x=>[x.Campo,x.Valor]));
  assert.deepEqual(p,original);
  assert.equal(count['Oportunidades por señales'],0);
  assert.equal(count['Oportunidades formales conocidas'],1);
  assert.equal(count['Señales conservadas'],2);
  assert.equal(count.Geografía,'Provincia de muestra, España');
  assert.equal(w.Oportunidades[0].Empresa,'Ejemplo');
  assert.equal(w.Oportunidades[0].Grupo,'Formal conocida');
  assert.equal(w.Oportunidades[0]['Prioridad registrada'],'B');
  assert.equal(w.Oportunidades[0].Evidencias,1);
  assert.equal(w.Evidencias[0].URL,'https://example.org/public');
  assert.equal(w.Seguimiento[0].Empresa,'Vigilar');
  assert.equal(w.Antecedentes[0].Empresa,'Anterior');
  assert.equal(w['Revisión comercial'][0]['Información pendiente'],'Sede sin acreditar');
  assert.equal(w['Pendientes de revisión'][0].Empresa,'Ejemplo');
  assert.equal(w.Señales[0]['Fecha del hecho'],'2025-12-01');
  assert.deepEqual(w.Señales.map(x=>x.Estado),['Verificada','Sin verificar']);
  assert.ok(!w.Prospección);
  assert.doesNotMatch(JSON.stringify(w),/actuar ahora|compra confirmada/i);
});

test('prospecting has its own status, territory and next check, never a new ranked opportunity',()=>{
  const p=limited();
  p.portfolio_summary.client_layers.prospecting_opportunities=[
    {...prospect(),signal_date:'2026-02-01',date_basis:'Publicación',source_url:'https://example.org/hito'},{...prospect(),company:'Otra',score:0,signal_count:0,priority:'Seguimiento'},
  ];
  const w=sheets(p);
  assert.equal(w.Oportunidades.length,1);
  assert.deepEqual(w.Prospección[0],{Empresa:'Ejemplo',Título:'Comprobar alcance','Prioridad de prospección':'Alta',
    'Confianza territorial':'Por confirmar','Estado comercial':'En estudio','N.º señales':2,
    'Puntuación sobre 100':86,'Qué comprobar':'Identificar sede.','Fecha de referencia':'2026-02-01','Tipo de fecha':'Publicación',Fuente:'https://example.org/hito'});
  assert.equal(w.Prospección[1]['Puntuación sobre 100'],0);
  assert.equal(w.Prospección[1]['N.º señales'],0);
});

test('an earlier formal-to-ranking adapter is not treated as an additional ranked opportunity',()=>{
  const p=limited();
  p.portfolio_summary.client_layers.signal_opportunities=[{...p.opportunities[0],rank:1,ranking_reason:'Adaptación anterior'}];
  const w=sheets(p);
  assert.equal(w.Oportunidades.length,1);
  assert.equal(w.Oportunidades[0].Grupo,'Formal conocida');
  assert.ok(!w['Cartera formal']);
  assert.equal(w.Evidencias.length,1);
});

test('keeps a genuine ranked list and its own signal details separate from the retained data',()=>{
  const p=limited();
  p.executive_summary.counts.signal_opportunities=1;
  p.portfolio_summary.client_layers.signal_opportunities=[{
    company:'Con ranking',rank:1,opportunity_rank_score:70,
    signals:[{title:'Primera señal',signal_strength:66},{title:'Otra señal',signal_strength:55}],
  }];
  const w=sheets(p);
  assert.equal(w.Oportunidades[0]['Opportunity Rank'],70);
  assert.equal(w.Oportunidades[0].Empresa,'Con ranking');
  assert.equal(w.Señales[0]['Signal Strength'],66);
  assert.equal(w.Señales.length,2);
  assert.equal(w['Cartera formal'][0].Empresa,'Ejemplo');
  assert.equal(w['Señales conservadas'].length,2);
});

test('client fields only, including when a restricted card is referenced from another layer',()=>{
  const p=limited(), layers=p.portfolio_summary.client_layers;
  p.inventory=[{title:'PRIVATE inventory'}];
  p.opportunities[0].next_action='PRIVATE historical action';
  p.opportunities.push(
    {visibility:'inventory_only',opportunity_id:'hidden',company:'PRIVATE reference',stage:'qualified'},
    {company:'PRIVATE excluded',title:'PRIVATE',scope_excluded:true,stage:'active'},
    {company:'PRIVATE non-current',title:'PRIVATE',current_commercial_opportunity:false,stage:'qualified'},
  );
  layers.retained_historical_opportunities.push({opportunity_id:'hidden',title:'PRIVATE title'});
  layers.pending_opportunities.push({company:'PRIVATE pending',scope_excluded:true});
  layers.prospecting_opportunities=[
    {...prospect(),company:'=SUM(A1:A5)',next_check:'@mention',id:'PRIVATE id',prior_report:'PRIVATE prior'},
    {...prospect(),company:'PRIVATE account',opportunity_id:'hidden'},
  ];
  layers.candidate_reviews[0].primary_signal={title:'PRIVATE object'};
  p.signals.push({title:'PRIVATE indication',status:'rejected'},{title:'PRIVATE hidden',visibility:'inventory_only'});
  p.source_index=[{url:'https://example.org/PRIVATE',public:false}];
  p.opportunities[0].evidence_bundle.push(
    {claim:'PRIVATE rejected',review_status:'rejected',source_item:{canonical_url:'https://example.org'}},
    {claim:'PRIVATE internal',source_item:{canonical_url:'file:///PRIVATE'}},
    {claim:'PRIVATE secret',source_item:{canonical_url:'https://example.org',public:false}},
  );
  const w=sheets(p);
  assert.doesNotMatch(JSON.stringify(w),/PRIVATE/);
  assert.equal(w.Prospección.length,1);
  assert.equal(w.Prospección[0].Empresa,"'=SUM(A1:A5)");
  assert.equal(w.Prospección[0]['Qué comprobar'],"'@mention");
  assert.equal(w.Evidencias.length,1);
});

test('RE1 acceptance, publication and approval are mandatory even with prospecting data',()=>{
  const p=nativeReport();
  p.portfolio_summary.client_layers.prospecting_opportunities=[prospect()];
  assert.throws(()=>exportBytes(p),/native_research_engine_acceptance_required/);
  p.metadata.research_engine.approval.native_release_accepted=true;
  assert.throws(()=>exportBytes(p),/native_research_engine_acceptance_required/);
  approve(p);
  p.metadata.research_engine.approval.status='candidate';
  assert.throws(()=>exportBytes(p),/aprobado/);
});

test('previous approved RE1 exports retain the original renderer and identical bytes',()=>{
  const p=nativeReport();
  approve(p);
  assert.deepEqual(exportBytes(p),Buffer.from(workbookFromApprovedJson(XLSX,p)));
  assert.ok(!sheets(p).Prospección);
});

test('a preceding native export cannot add format records to a later limited workbook',()=>{
  const p=nativeReport();
  approve(p);
  const expected=exportBytes(limited());
  exportBytes(p);
  assert.deepEqual(exportBytes(limited()),expected);
});

test('new native reports use empty worksheet slots for retained cards and signals',()=>{
  const p=nativeReport();
  approve(p);
  p.portfolio_summary.client_layers.signal_opportunities=[];
  p.portfolio_summary.client_layers.prospecting_opportunities=[];
  p.metadata.research_engine.signal_dispositions=[];
  p.opportunities=limited().opportunities;
  const w=sheets(p);
  assert.equal(w.Oportunidades[0].Empresa,'Ejemplo');
  assert.equal(w.Señales.length,p.signals.length);
  assert.equal(w.Resumen.find(x=>x.Campo==='Oportunidades por señales').Valor,0);
  assert.equal(w.Resumen.find(x=>x.Campo==='Oportunidades formales conocidas').Valor,1);
  assert.ok(!w['Cartera formal'] && !w['Señales conservadas']);
});

test('new approved RE1 keeps native sheets and supplements the public portfolio by identity',()=>{
  const p=nativeReport(), layers=p.portfolio_summary.client_layers;
  approve(p);
  const previous=sheets(p);
  layers.prospecting_opportunities=[prospect()];
  layers.candidate_reviews=limited().portfolio_summary.client_layers.candidate_reviews;
  layers.monitoring_opportunity_context=[{opportunity_id:'case',current_commercial_opportunity:false}];
  layers.retained_historical_opportunities=[{opportunity_id:'hidden',scope_excluded:true}];
  p.opportunities=[
    {opportunity_id:'case',companies:[{name:'Vigilar'}],title:'Compartido',stage:'qualified'},
    {opportunity_id:'known',companies:[{name:'Ejemplo'}],title:'Compartido',stage:'active'},
    {opportunity_id:'hidden',company:'PRIVATE',stage:'qualified',title:'PRIVATE'},
  ];
  const w=sheets(p);
  for(const name of ['Oportunidades','Señales','Universo','Cambios','Pendientes'])assert.deepEqual(w[name],previous[name]);
  assert.equal(w['Cartera formal'].length,1);
  assert.equal(w['Cartera formal'][0].Empresa,'Ejemplo');
  assert.equal(w.Seguimiento[0].Empresa,'Vigilar');
  assert.equal(w.Prospección[0].Empresa,'Ejemplo');
  assert.equal(w['Revisión comercial'].length,1);
  assert.equal(w['Señales conservadas'].length,p.signals.length);
  assert.doesNotMatch(JSON.stringify(w),/PRIVATE/);
});

test('one commercial row per account with separate source-backed matters, a formal detail and no duplicated list',()=>{
  const p=unified();
  p.portfolio_summary.client_layers.prospecting_opportunities=[{...prospect(),company:'OBSOLETE'}];
  const before=structuredClone(p);
  const w=sheets(p), counts=Object.fromEntries(w.Resumen.map(x=>[x.Campo,x.Valor]));
  assert.deepEqual(p,before);
  assert.deepEqual(Object.keys(w).slice(0,4),['Resumen','Oportunidades','Asuntos','Evidencias']);
  assert.equal(counts['Oportunidades (empresas)'],2);
  assert.equal(counts['Asuntos comerciales'],3);
  assert.equal(counts['Fuentes distintas en los asuntos'],2);
  assert.equal(counts['Oportunidades formales conocidas'],1);
  assert.ok(!('Oportunidades por señales' in counts) && !('Prospección' in counts));
  assert.ok(!w.Prospección);
  assert.doesNotMatch(JSON.stringify(w),/OBSOLETE/);
  assert.deepEqual(w.Oportunidades.map(x=>x.Empresa),['Ejemplo','Otra']);
  assert.equal(w.Oportunidades[0]['Formales conocidas'],1);
  assert.equal(w.Oportunidades[0]['Fuentes distintas'],2);
  assert.equal(w.Oportunidades[0].Asuntos,2);
  assert.equal(w.Oportunidades[0]['Madurez comercial'],'Pendiente de revisión');
  assert.equal(w.Oportunidades[0]['Nivel de evidencia'],'Evidencia documental');
  assert.equal(w.Oportunidades[1]['Puntuación sobre 100'],0);
  assert.equal(w.Oportunidades[1]['N.º señales'],0);
  assert.equal(w.Oportunidades[1]['Formales conocidas'],0);
  assert.equal(w.Asuntos[2].Base,'Indicio pendiente');
  assert.deepEqual(w.Asuntos.map(t=>t['N.º asunto']),['1.1','1.2','2.1']);
  assert.equal(w.Evidencias.length,4);
  assert.deepEqual(w.Evidencias.map(e=>e['N.º asunto']),['1.1','1.1','1.2','2.1']);
  for(const fact of w.Evidencias){
    const topic=w.Asuntos.find(t=>t['N.º asunto']===fact['N.º asunto']);
    for(const k of ['Asunto','Empresa','Base','Hipótesis comercial'])assert.equal(fact[k],topic[k]);
  }
  assert.equal(w.Evidencias[0].Publicación,'2025-11-06');
  assert.equal(w.Evidencias[1]['Afirmación de la fuente'],'Se anuncia una línea de acabado.');
  assert.equal(w['Cartera formal'][0].Empresa,'Ejemplo');
  assert.equal(w['Evidencias de cartera'].length,1);
  assert.equal(w.Seguimiento.length,1);
  assert.equal(w.Antecedentes.length,1);
  const book=XLSX.read(exportBytes(p),{type:'buffer'});
  for(const tab of ['Oportunidades','Asuntos','Evidencias','Cartera formal']){
    assert.equal(book.Sheets[tab]['!autofilter'].ref,book.Sheets[tab]['!ref']);
  }
  assert.equal(book.Sheets.Evidencias.H2.l.Target,'https://example.org/public');
  assert.equal(book.Sheets.Evidencias.H3.l.Target,'https://example.org/news');
});

test('new evidence requires visible exact URL approval and cannot disclose raw or rejected fields',()=>{
  const p=unified(), [account]=p.portfolio_summary.client_layers.commercial_opportunities;
  const [line]=account.lines;
  const secrets=[
    {url:'https://example.org/unapproved',approved:false},
    {url:'https://example.org/no-approval'},
    {url:'https://example.org/restricted',approved:true,visibility:'inventory_only'},
    {url:'https://example.org/internal',approved:true,public:false},
    {url:'https://user:password@example.org/document',approved:true},
    {url:'file:///tmp/PRIVATE',approved:true},
    {url:'javascript:alert(1)',approved:true},
  ];
  p.source_index.push(...secrets.map(x=>({...x,title:'PRIVATE'})));
  p.ecosystem=[{actor:'Actor',source_refs:secrets.map(x=>x.url)}];
  p.opportunities[0].evidence_bundle.push({claim:'PRIVATE',source_item:{canonical_url:secrets[0].url}});
  line.sources.push(...secrets.map(x=>({url:x.url,claim:'PRIVATE'})),
    {url:'https://example.org/public?new=true',claim:'PRIVATE'},
    {url:'https://example.org/public',claim:'PRIVATE',review_status:'rejected'},
    {url:'https://example.org/public',claim:'PRIVATE',scope_excluded:true});
  account.lines.push({...line,scope_excluded:true,title:'PRIVATE'});
  p.portfolio_summary.client_layers.commercial_opportunities.push({visibility:'inventory_only',company:'PRIVATE'});
  account.owner_account_id='PRIVATE';
  account.hypothesis='=A1+A2';
  line.next_check='@mention';
  line.sources[0].claim='+SUM(1,2)';
  const w=sheets(p);
  assert.equal(w.Oportunidades.length,2);
  assert.equal(w.Asuntos.length,3);
  assert.equal(w.Evidencias.length,4);
  assert.equal(w.Fuentes.length,2);
  assert.equal(w['Evidencias de cartera'].length,1);
  assert.doesNotMatch(JSON.stringify(w),/PRIVATE|password|javascript:|example\.org\/unapproved/);
  assert.equal(w.Oportunidades[0]['Hipótesis comercial'],"'=A1+A2");
  assert.equal(w.Asuntos[0]['Qué comprobar'],"'@mention");
  assert.equal(w.Evidencias[0]['Afirmación de la fuente'],"'+SUM(1,2)");
});

test('rejects a visible commercial matter without an approved source and a visible account without matters',()=>{
  const p=unified();
  const account=p.portfolio_summary.client_layers.commercial_opportunities[0];
  account.lines[1].sources=[{url:'https://example.org/public/',approved:true}];
  assert.throws(()=>exportBytes(p),/commercial_line_requires_approved_source/);
  account.lines=[];
  assert.throws(()=>exportBytes(p),/commercial_account_requires_visible_lines/);
});

test('an explicitly empty new list cannot fall back to a legacy prospect or count a formal card twice',()=>{
  const p=unified();
  p.portfolio_summary.client_layers.commercial_opportunities=[];
  p.portfolio_summary.client_layers.prospecting_opportunities=[prospect()];
  const w=sheets(p);
  assert.equal(w.Oportunidades.length,0);
  assert.ok(!w.Prospección);
  assert.equal(w['Cartera formal'].length,1);
  assert.equal(w.Resumen.find(x=>x.Campo==='Oportunidades (empresas)').Valor,0);
});

test('native approval still applies to the unified view and preserves its genuine ranking as detail',()=>{
  const p=unified(nativeReport());
  assert.throws(()=>exportBytes(p),/native_research_engine_acceptance_required/);
  approve(p);
  const w=sheets(p);
  assert.deepEqual(w.Oportunidades.map(x=>x.Empresa),['Ejemplo','Otra']);
  assert.equal(w['Ranking por señales'].length,p.portfolio_summary.client_layers.signal_opportunities.length);
  assert.equal(w.Resumen.find(x=>x.Campo==='Oportunidades (empresas)').Valor,2);
  assert.ok(!w.Prospección);
  assert.equal(w.Evidencias.length,4);
  p.metadata.research_engine.approval.status='candidate';
  assert.throws(()=>exportBytes(p),/aprobado/);
});
