import * as XLSX from "../_shared/xlsx-0.20.3.mjs";
import { createClient } from "npm:@supabase/supabase-js@2";
import { workbookFromApprovedJson } from "../../../site/report/engine-report.mjs";

const origins = new Set((Deno.env.get("REPORT_ALLOWED_ORIGINS") || "https://induradar.com,https://www.induradar.com").split(",").map((x)=>x.trim()).filter(Boolean));
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SITE = (Deno.env.get("REPORT_PUBLIC_BASE_URL") || "https://induradar.com").replace(/\/+$/, "");

function headers(origin:string|null, type="application/json; charset=utf-8") {
  const h=new Headers({"Access-Control-Allow-Headers":"authorization, content-type","Access-Control-Allow-Methods":"GET, POST, OPTIONS","Access-Control-Expose-Headers":"Content-Disposition, Content-Length","Cache-Control":"private, no-store, max-age=0","Content-Type":type,"Vary":"Origin","X-Content-Type-Options":"nosniff"});
  if(origin && origins.has(origin)) h.set("Access-Control-Allow-Origin",origin);
  return h;
}
function respond(body:Record<string,unknown>,status:number,origin:string|null){return new Response(JSON.stringify(body),{status,headers:headers(origin)});}
function obj(v:any){return v&&typeof v==="object"&&!Array.isArray(v)?v:{};}
function arr(v:any){return Array.isArray(v)?v:[];}
function txt(v:any):string{
  if(v===null||v===undefined)return "";
  if(typeof v==="string")return v.trim();
  if(typeof v==="number"||typeof v==="boolean")return String(v);
  if(Array.isArray(v))return v.map((x)=>typeof x==="string"||typeof x==="number"?String(x):String(obj(x).label||obj(x).name||obj(x).title||obj(x).value||"")).filter(Boolean).join(" · ");
  const o=obj(v); return String(o.label||o.name||o.title||o.summary||"").trim();
}
function safe(v:any):string|number|boolean{
  if(typeof v==="number"||typeof v==="boolean")return v;
  const s=txt(v); return /^[=+\-@]/.test(s)?"'"+s:s;
}
function refs(v:any){return arr(v).filter(x=>typeof x==="string"||visible(x)).map((x)=>typeof x==="string"?x:String(obj(x).canonical_url||obj(x).url||"")).filter(Boolean).join("\n");}
function typeLabel(code:any){
  const m:any={industrial_manufacturer:"Fabricante industrial / planta",machine_builder_oem:"Fabricante de maquinaria / OEM",engineering_integrator_epc:"Ingeniería / integrador / EPC",component_manufacturer:"Fabricante de componentes",technology_provider:"Proveedor tecnológico",industrial_distributor:"Distribuidor industrial",industrial_services_maintenance:"Servicios / mantenimiento industrial",logistics_operator:"Operador logístico",technology_research_center:"Centro tecnológico / investigación"};
  const k=txt(code); return m[k]||k.replaceAll("_"," ");
}
function signalLabel(code:any){
  const m:any={new_factory:"Nueva fábrica",facility_expansion:"Ampliación de instalaciones",new_production_line:"Nueva línea de producción",machinery_purchase_renewal:"Compra o renovación de maquinaria",automation_robotization:"Automatización o robotización",industrial_digitalization:"Digitalización industrial",energy_decarbonization:"Energía o descarbonización",quality_inspection_traceability:"Calidad, inspección o trazabilidad",maintenance_modernization:"Modernización o mantenimiento",tender_procurement:"Licitación o compra pública",grant_public_aid:"Ayuda o subvención",international_expansion:"Expansión internacional",product_machine_redesign:"Nuevo producto o rediseño",capacity_increase:"Aumento de capacidad",key_hiring:"Contratación relevante",industrial_real_estate_move:"Nueva nave, traslado o suelo industrial",merger_acquisition_ownership_change:"Cambio corporativo / M&A",strategic_partnership:"Alianza estratégica",new_executive:"Nuevo responsable",fair_product_launch:"Feria o lanzamiento",operational_problem:"Problema operativo"};
  const k=txt(code); return m[k]||k.replaceAll("_"," ");
}
function get(root:any, keys:string[]){return keys.reduce((v,k)=>obj(v)[k],root);}
function addSheet(wb:any,name:string,rows:any[],widths:number[]){
  const clean=rows.map((r)=>Object.fromEntries(Object.entries(r).map(([k,v])=>[k,safe(v)])));
  const ws=clean.length?XLSX.utils.json_to_sheet(clean):XLSX.utils.aoa_to_sheet([["Sin datos"]]);
  ws["!cols"]=widths.map((wch)=>({wch}));
  if(name!=="Resumen" && clean.length && ws["!ref"])ws["!autofilter"]={ref:ws["!ref"]};
  if(emptySheet(wb,name))wb.Sheets[name]=ws;
  else XLSX.utils.book_append_sheet(wb,ws,name);
}
function emptySheet(wb:any,name:string){
  const ws=wb.Sheets[name];
  return ws?.["!ref"]==="A1" && ws.A1?.v==="Sin datos";
}

// Only consume the authorized XLSX payload. A private inventory entry must
// never reappear via a reference from another layer of the same portfolio.
function visible(row:any){
  return row && typeof row==="object" && !Array.isArray(row)
    && (row.visibility==null || ["client","client_visible","public","visible"].includes(row.visibility))
    && !row.scope_excluded && !row.inventory_only && !row.internal_only
    && row.client_visible!==false && row.visible_to_client!==false && row.public!==false;
}
function clientText(v:any){
  return typeof v==="string" ? v.trim() : "";
}
function clientList(v:any){
  return Array.isArray(v) ? v.map(clientText).filter(Boolean).join("\n") : clientText(v);
}
function companyName(row:any){
  return clientText(row.company) || clientText(arr(row.companies).find(visible)?.name);
}
function publicUrl(value:any):boolean{
  return typeof value==="string" && /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/|$)/i.test(value)
    && !/[\s\x00-\x1f\x7f\\]/.test(value);
}
function approvedIndex(p:any){
  const urls=new Set<string>();
  const sources=arr(p.source_index).filter(x=>visible(x)&&x.approved===true&&x.document_reviewed!==false
    && (publicUrl(x.url)||publicUrl(x.canonical_url)));
  for(const x of sources){
    for(const url of [x.url,x.canonical_url])if(publicUrl(url))urls.add(url);
  }
  return {urls,sources};
}
// Apply the same approved URL set to the older reference columns of new
// editions, without editing the sealed payload or changing legacy workbooks.
function commercialProjection(p:any){
  const {urls,sources}=approvedIndex(p);
  const layers=p.portfolio_summary.client_layers;
  const references=(x:any)=>arr(x.source_refs).filter(r=>typeof r==="string"?urls.has(r)
    :visible(r)&&r.approved!==false&&urls.has(r.url||r.canonical_url))
    .map(r=>typeof r==="string"?{url:r}:{url:r.url||r.canonical_url});
  const withReferences=(x:any)=>({...x,source_refs:references(x)});
  return {
    ...p,
    source_index:sources.map(x=>({...x,url:urls.has(x.url)?x.url:x.canonical_url,
      canonical_url:urls.has(x.canonical_url)?x.canonical_url:x.url})),
    ecosystem:arr(p.ecosystem).filter(visible).map(withReferences),
    portfolio_summary:{...p.portfolio_summary,client_layers:{
      ...layers,
      company_universe:arr(layers.company_universe).filter(visible).map(withReferences),
      signal_opportunities:arr(layers.signal_opportunities).filter(visible).map(x=>({
        ...withReferences(x),signals:arr(x.signals).filter(visible).map(withReferences),
      })),
    }},
  };
}
function countValue(v:any){
  return Number.isSafeInteger(v) && v>=0?v:"";
}
function commercialRows(p:any, rows:any[], allowed:(x:any)=>boolean){
  const index=approvedIndex(p);
  const accounts:any[]=[], topics:any[]=[], evidence:any[]=[];
  const cited=new Set<string>();
  // The account order and all assessments come from the approved client view.
  // Only spreadsheet ordinals are generated here. No ledger keys are exported.
  for(const row of rows){
    if(!allowed(row))continue;
    const company=clientText(row.company), order=accounts.length+1;
    const accountUrls=new Set<string>();
    let lines=0;
    for(const line of arr(row.lines)){
      if(!allowed(line))continue;
      const title=clientText(line.title), basis=clientText(line.basis);
      const hypothesis=clientText(line.hypothesis);
      const sources=arr(line.sources).filter(x=>allowed(x)&&x.approved!==false
        && (x.review_status==null||x.review_status==="approved") && index.urls.has(x.url));
      if(!company||!title||!sources.length)throw new Error("commercial_line_requires_approved_source");
      const key=order+"."+(++lines);
      const urls=new Set<string>();
      for(const src of sources){
        urls.add(src.url);
        accountUrls.add(src.url);
        cited.add(src.url);
        evidence.push({
          Empresa:company,"N.º asunto":key,Asunto:title,Base:basis,
          "Afirmación de la fuente":clientText(src.claim),Documento:clientText(src.title),
          Publicación:clientText(src.published_at).slice(0,10),URL:src.url,
          "Hipótesis comercial":hypothesis,
        });
      }
      topics.push({
        Empresa:company,"N.º asunto":key,Asunto:title,Base:basis,
        "Hipótesis comercial":hypothesis,"Qué comprobar":clientText(line.next_check),
        "N.º señales":countValue(line.signal_count),"Fuentes distintas":urls.size,
      });
    }
    if(!lines)throw new Error("commercial_account_requires_visible_lines");
    accounts.push({
      Orden:order,Empresa:company,Prioridad:clientText(row.priority),
      "Puntuación sobre 100":Number.isFinite(row.score)&&row.score>=0&&row.score<=100?row.score:"",
      "Madurez comercial":clientText(row.maturity),"Nivel de evidencia":clientText(row.evidence_level),
      "Confianza territorial":clientText(row.territorial_confidence),Oportunidad:clientText(row.title),
      "Hipótesis comercial":clientText(row.hypothesis),"Qué comprobar":clientText(row.next_check),
      Asuntos:lines,"N.º señales":countValue(row.signal_count),"Fuentes distintas":accountUrls.size,
      "Formales conocidas":countValue(row.formal_count),
    });
  }
  return {accounts,topics,evidence,cited,index};
}
function clientPortfolio(p:any){
  const layers=obj(get(p,["portfolio_summary","client_layers"]));
  const cards=arr(p.opportunities), watch=arr(layers.monitoring_opportunity_context);
  const history=arr(layers.retained_historical_opportunities);
  const restricted=new Set([...cards,...watch,...history].filter(x=>!visible(x)).map(x=>x?.opportunity_id).filter(Boolean));
  const allowed=(x:any)=>visible(x) && !restricted.has(x.opportunity_id);
  const commercial=Array.isArray(layers.commercial_opportunities)
    ? commercialRows(p,layers.commercial_opportunities,allowed) : null;
  const byId=new Map(cards.filter(x=>allowed(x)&&x.opportunity_id).map(x=>[x.opportunity_id,x]));
  const contextIds=new Set([...watch,...history].map(x=>x?.opportunity_id).filter(Boolean));
  const context=(rows:any[])=>rows.filter(allowed).map(x=>byId.get(x.opportunity_id) || x);
  const formal=cards.filter(x=>allowed(x) && !contextIds.has(x.opportunity_id)
    && x.current_commercial_opportunity!==false && ["qualified","active"].includes(x.stage));
  const ranked=arr(layers.signal_opportunities).filter(x=>allowed(x)&&x.current_commercial_opportunity!==false);
  // An older approved projection copied its formal rows into signal_opportunities
  // for the original exporter. An ordinal assigned by that adapter is not a score.
  const adapted=ranked.length>0 && ranked.length===formal.length
    && get(p,["executive_summary","counts","signal_opportunities"])===0
    && ranked.every((x,i)=>x.rank===i+1 && x.title===formal[i].title && x.company===formal[i].company
      && !x.opportunity_rank_score && !x.signal_score);
  return {
    commercial,
    ranked:adapted?[]:ranked, formal, watch:context(watch), history:context(history),
    signals:arr(p.signals).filter(x=>visible(x)&&clientText(x.title)&&!["rejected","discarded"].includes(x.status)),
    reviews:arr(layers.candidate_reviews).filter(x=>allowed(x)&&clientText(x.company)),
    pending:arr(layers.pending_opportunities).filter(x=>allowed(x)&&clientText(x.company)),
    prospects:arr(layers.prospecting_opportunities).filter(x=>allowed(x)&&clientText(x.company)),
  };
}
function addAccountSheets(wb:any, commercial:ReturnType<typeof commercialRows>){
  const {accounts,topics,evidence}=commercial;
  // Preserve a separate signal ranking, if any, without competing for the
  // main tab. This also handles the placeholder supplied by the RE1 renderer.
  if(wb.Sheets.Oportunidades){
    const original=wb.Sheets.Oportunidades;
    const hasRanking=!emptySheet(wb,"Oportunidades");
    delete wb.Sheets.Oportunidades;
    wb.SheetNames.splice(wb.SheetNames.indexOf("Oportunidades"),1);
    if(hasRanking)XLSX.utils.book_append_sheet(wb,original,"Ranking por señales");
  }
  addSheet(wb,"Oportunidades",accounts,[9,34,18,24,44,40,44,60,70,72,13,16,20,22]);
  addSheet(wb,"Asuntos",topics,[34,15,62,32,70,72,16,20]);
  addSheet(wb,"Evidencias",evidence,[34,15,62,32,76,58,18,74,68]);
  evidence.forEach((row,i)=>{
    XLSX.utils.cell_set_hyperlink(wb.Sheets.Evidencias["H"+(i+2)],row.URL,"Abrir la fuente pública");
  });
  const first=["Resumen","Oportunidades","Asuntos","Evidencias"];
  wb.SheetNames=[...first,...wb.SheetNames.filter((name:string)=>!first.includes(name))];
}
function addCommercialSheets(wb:any, data:ReturnType<typeof clientPortfolio>){
  const {formal,watch,history,signals,reviews,pending,prospects,commercial}=data;
  if(commercial)addAccountSheets(wb,commercial);
  const counts=[
    ...(commercial?[
      ["Asuntos comerciales",commercial.topics.length],
      ["Fuentes distintas en los asuntos",commercial.cited.size],
      ["Cómo leer la cartera","Cada empresa figura una vez en Oportunidades. Filtra Asuntos y Evidencias por empresa y número de asunto para contrastar cada hipótesis."],
      ["Interpretación","La prioridad orienta la revisión comercial. La puntuación y las hipótesis no confirman una compra. Las fichas formales son detalle de cartera y no se suman al total de empresas."],
    ]:[]),
    ["Oportunidades formales conocidas",formal.length],["En seguimiento",watch.length],
    ["Antecedentes históricos",history.length],["Señales conservadas",signals.length],
    ["Revisiones comerciales",reviews.length],["Empresas pendientes de revisión",pending.length],
    ...(!commercial?[
      ["Prospección",prospects.length],
      ["Interpretación","La cartera conserva antecedentes. Las señales y la prioridad de prospección orientan la revisión comercial. Por sí solas no acreditan revalidación, presupuesto ni una compra abierta."],
    ]:[]),
  ];
  const summary=wb.Sheets.Resumen;
  // The native renderer's original "Oportunidades" count is the ranked list.
  for(const key of Object.keys(summary)){
    if(!/^A\d+$/.test(key))continue;
    if(commercial && ["Oportunidades","Oportunidades por señales"].includes(summary[key].v)){
      XLSX.utils.sheet_add_aoa(summary,[["Oportunidades (empresas)",commercial.accounts.length]],{origin:key});
    }else if(summary[key].v==="Oportunidades")summary[key].v="Oportunidades por señales";
  }
  if(commercial)summary["!cols"]=[{wch:42},{wch:105}];
  XLSX.utils.sheet_add_aoa(summary,counts,{origin:-1});
  if(summary["!autofilter"])summary["!autofilter"]={ref:summary["!ref"]};

  if(!commercial && prospects.length) addSheet(wb,"Prospección",prospects.map(x=>({
    Empresa:clientText(x.company),Título:clientText(x.title),"Prioridad de prospección":clientText(x.priority),
    "Confianza territorial":clientText(x.territorial_confidence),"Estado comercial":clientText(x.commercial_status),
    "N.º señales":Number.isInteger(x.signal_count)&&x.signal_count>=0?x.signal_count:"",
    "Puntuación sobre 100":Number.isFinite(x.score)&&x.score>=0&&x.score<=100?x.score:"",
    "Qué comprobar":clientText(x.next_check),
    "Fecha de referencia":clientText(x.signal_date).slice(0,10),"Tipo de fecha":clientText(x.date_basis),
    "Fuente":/^https?:\/\/[a-z0-9.-]+(\/|$)/i.test(clientText(x.source_url))?clientText(x.source_url):"",
  })),[32,62,24,32,36,14,22,78,18,18,72]);

  const evidence:any[]=[];
  function group(sheet:string,label:string,rows:any[]){
    if(!rows.length)return;
    const records=rows.map(x=>{
      const company=companyName(x), title=clientText(x.title);
      const facts=arr(x.evidence_bundle).filter(e=>visible(e)&&visible(e.source_item)
        && (e.review_status==="approved" || (e.review_status==null && !x.opportunity_id))
        && (!commercial || (commercial.index.urls.has(e.source_item.canonical_url)
          && e.approved!==false && e.source_item.approved!==false))
        && clientText(e.claim) && /^https?:\/\//i.test(clientText(e.source_item.canonical_url)));
      for(const e of facts)evidence.push({
        Empresa:company,Grupo:label,Oportunidad:title,Hecho:clientText(e.claim),
        Documento:clientText(e.source_item.title),URL:clientText(e.source_item.canonical_url),
        Publicación:clientText(e.source_item.published_at).slice(0,10),
      });
      return {Empresa:company,Grupo:label,"Prioridad registrada":clientText(x.priority),
        Oportunidad:title,"Hecho documentado":clientText(x.summary_neutral),
        "Necesidades probables":clientList(x.probable_needs),Cautelas:clientList(x.risks),Evidencias:facts.length};
    });
    addSheet(wb,sheet,records,[32,28,21,65,75,60,78,15]);
  }
  const hasRanking=wb.Sheets.Oportunidades && !emptySheet(wb,"Oportunidades");
  group(commercial||hasRanking?"Cartera formal":"Oportunidades","Formal conocida",formal);
  group("Seguimiento","En seguimiento",watch);
  group("Antecedentes","Histórica pendiente de revalidación",history);
  if(evidence.length)addSheet(wb,commercial?"Evidencias de cartera":"Evidencias",evidence,[32,28,60,85,58,72,16]);
  if(reviews.length)addSheet(wb,"Revisión comercial",reviews.map(x=>({
    Empresa:clientText(x.company),"Estado comercial":clientText(x.commercial_status),
    "Revisión de señales":clientText(x.review_status),"Señal principal":clientText(x.primary_signal),
    "Información pendiente":clientText(x.evidence_gap),"Qué comprobar":clientText(x.next_check),
  })),[32,34,36,72,62,78]);
  if(pending.length)addSheet(wb,"Pendientes de revisión",pending.map(x=>({Empresa:clientText(x.company)})),[42]);
  const hasSignalRows=wb.Sheets.Señales && !emptySheet(wb,"Señales");
  if(signals.length)addSheet(wb,hasSignalRows?"Señales conservadas":"Señales",signals.map(x=>({
    "Señal documental":clientText(x.title),
    Estado:x.status==="verified"?"Verificada":x.status==="raw"?"Sin verificar":"Pendiente de verificación",
    "Fecha del hecho":clientText(x.happened_at).slice(0,10),Publicación:clientText(x.published_at).slice(0,10),
  })),[85,30,18,18]);
}
// SheetJS registers custom date formats process-wide. A previous native
// workbook must not change the bytes of a subsequent client projection.
const exportFormats={...XLSX.SSF.get_table()};
function workbook(envelope:any){
  const source=obj(envelope.payload), ref=txt(envelope.report_reference), asOf=txt(envelope.as_of);
  const unified=Array.isArray(get(source,["portfolio_summary","client_layers","commercial_opportunities"]));
  const p=unified?commercialProjection(source):source;
  const layers=obj(get(p,["portfolio_summary","client_layers"]));
  if(obj(obj(p.metadata).research_engine).extension_version==="RE1.0.0") {
    const approval=obj(obj(obj(p.metadata).research_engine).approval);
    if(approval.native_release_accepted!==true||approval.production_publication_authorized!==true)
      throw new Error("native_research_engine_acceptance_required");
    // Older accepted native reports keep their exact approved rendering.
    const append=unified || Array.isArray(layers.prospecting_opportunities)
      ? (wb:any)=>addCommercialSheets(wb,clientPortfolio(p)) : undefined;
    const bytes=workbookFromApprovedJson(XLSX,p,append);
    return bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  }
  const portfolio=clientPortfolio(p), opps=portfolio.ranked;
  const profiles=arr(get(p,["section_narratives","company_profiles_v1","items"])).filter(visible);
  const universe=arr(layers.company_universe).filter(visible);
  const ecosystem=arr(p.ecosystem).filter(visible), sources=arr(p.source_index).filter(visible);
  const executive=obj(p.executive_summary), scope=obj(p.scope);
  const geography=arr(scope.geographies).map(x=>[x?.municipality,x?.province,x?.country].map(clientText).filter(Boolean).join(", ")||txt(x)).filter(Boolean).join(" · ");
  const byId=new Map(),byName=new Map();
  for(const raw of profiles){const q=obj(raw); if(q.company_id)byId.set(String(q.company_id),q); if(q.name)byName.set(String(q.name).toLocaleLowerCase("es"),q);}
  const prof=(op:any)=>byId.get(String(op.company_id||""))||byName.get(txt(op.company).toLocaleLowerCase("es"))||{};
  const wb=XLSX.utils.book_new();
  wb.SSF={...exportFormats};
  wb.Props={Title:"InduRadar "+ref,Subject:"Informe de señales y oportunidades industriales",Author:"InduRadar",Company:"InduRadar",Comments:"Proyección determinista del Report JSON aprobado. No realiza investigación.",CreatedDate:new Date("2000-01-01T00:00:00Z"),ModifiedDate:new Date("2000-01-01T00:00:00Z")};
  addSheet(wb,"Resumen",[
    {Campo:"Referencia",Valor:ref},{Campo:"Fecha de corte",Valor:asOf},{Campo:"Título",Valor:txt(obj(p.metadata).report_title||scope.title)},
    {Campo:"Objetivo",Valor:txt(scope.research_objective)},{Campo:"Oferta",Valor:txt(scope.offer)},{Campo:"Geografía",Valor:geography||txt(scope.geographies)},
    {Campo:"Sectores",Valor:txt(scope.sectors)},{Campo:"Oportunidades por señales",Valor:opps.length},{Campo:"Universo empresarial",Valor:universe.length||profiles.length},
    {Campo:unified?"Registros de fuentes aprobadas":"Fuentes",Valor:sources.length},{Campo:"Conclusión ejecutiva",Valor:txt(executive.conclusion||executive.summary||executive.main_conclusion)},
    ...(opps.length?[
      {Campo:"Opportunity Rank",Valor:"0–100, dominado por la señal principal, con aportación decreciente de señales adicionales."},
      {Campo:"Temperature",Valor:"Hot indica mayor urgencia relativa, Warm una ventana próxima y Cold un horizonte distante."},
    ]:[]),
  ],[40,95]);
  if(opps.length||!portfolio.formal.length)addSheet(wb,"Oportunidades",opps.map((raw)=>{
    const op=obj(raw),q=prof(op),loc=obj(q.primary_location),s=obj(arr(op.signals).find(visible)),ed=obj(op.editorial);
    return {Orden:Number(op.rank||0)||"","Opportunity Rank":Number(op.opportunity_rank_score||op.signal_score||0)||"",Temperature:txt(op.temperature),"Signal Strength":Number(op.signal_strength||s.signal_strength||0)||"",Earliness:Number(op.earliness||s.earliness||0)||"",Empresa:txt(op.company),"Razón social":txt(q.legal_name),"CIF/NIF":txt(q.tax_id),Tipo:typeLabel(op.company_type||q.company_type_code),Provincia:txt(op.province||loc.province),Población:txt(op.municipality||loc.municipality),País:txt(op.country||loc.country),Web:txt(q.website||op.website),"N.º señales":Number(op.signal_count||arr(op.signals).length),"Señal principal":txt(s.title),"Tipo señal principal":signalLabel(s.signal_type),"Razón del ranking":txt(op.ranking_reason),"Por qué ahora":txt(ed.why_now),"Necesidad probable":txt(ed.probable_need),"Siguiente acción":txt(ed.next_action||op.next_action),"Rol objetivo":txt(op.target_role),Fuentes:refs(op.source_refs)};
  }),[8,16,12,15,12,30,32,15,25,18,18,15,30,10,42,26,72,58,58,58,32,70]);
  const signalRows:any[]=[];
  for(const raw of opps){const op=obj(raw); for(const sr of arr(op.signals).filter(visible)){const s=obj(sr),c=obj(obj(s.signal_rank_profile).components); signalRows.push({Empresa:txt(op.company),"Opportunity Rank":Number(op.opportunity_rank_score||op.signal_score||0)||"",Temperature:txt(s.temperature),"Signal Strength":Number(s.signal_strength||0)||"",Earliness:Number(s.earliness||0)||"","Tipo de señal":signalLabel(s.signal_type),Señal:txt(s.title),Resumen:txt(s.summary),Fecha:txt(s.signal_at).slice(0,10),Materialidad:Number(c.materiality_scale||0)||"",Autoridad:Number(c.authority_quality||0)||"",Independencia:Number(c.independence_corroboration||0)||"",Concreción:Number(c.concreteness||0)||"","Valor incremental":Number(c.incremental_value||0)||"",Fuentes:refs(s.source_refs)});}}
  if(signalRows.length||!portfolio.signals.length)addSheet(wb,"Señales",signalRows,[30,16,12,15,12,28,55,75,13,13,13,15,13,18,75]);
  addCommercialSheets(wb,portfolio);
  const universeRows=(universe.length?universe:profiles).map((raw)=>{const u=obj(raw),q=byId.get(String(u.company_id||""))||byName.get(txt(u.company||u.name).toLocaleLowerCase("es"))||u,loc=obj(q.primary_location);return {Empresa:txt(q.name||u.company||u.name),"Razón social":txt(q.legal_name||u.legal_name),"CIF/NIF":txt(q.tax_id||u.tax_id),Tipo:typeLabel(q.company_type_code||u.company_type),Actividad:txt(q.activity_summary||u.activity),Provincia:txt(loc.province||u.province),Población:txt(loc.municipality||u.municipality),País:txt(loc.country||u.country),Web:txt(q.website||u.website),"Familias de producto":txt(q.product_family||u.product_family),"Áreas de aplicación":txt(q.application_area||u.application_area),Servicios:txt(q.service||u.service),Capacidades:txt(q.capability||u.capability),Estado:txt(u.research_status||u.review_status||u.status)};});
  addSheet(wb,"Universo",universeRows,[30,32,15,28,65,18,18,15,30,48,48,48,48,28]);
  addSheet(wb,"Ecosistema",ecosystem.map((raw)=>{const e=obj(raw);return {Actor:txt(e.actor||e.company||e.name||e.title),Rol:txt(e.role||e.type||e.classification||e.actor_role),Relevancia:txt(e.commercial_relevance||e.relevance||e.summary||e.rationale),Relación:txt(e.relationship||e.relation||e.relationship_to_opportunity||e.project_role),Trigger:txt(e.trigger||e.current_trigger||e.signal),Fuentes:refs(e.source_refs)};}),[32,26,62,52,48,70]);
  addSheet(wb,"Fuentes",sources.map((raw)=>{const s=obj(raw);return {Fuente:txt(s.source_name||s.name),Documento:txt(s.title||s.source_title),Tipo:txt(s.source_type),Dominio:txt(s.domain),URL:txt(s.canonical_url||s.url),Publicación:txt(s.published_at).slice(0,10),Verificación:txt(s.verified_at||s.last_verified_at||s.captured_at).slice(0,10)};}),[28,58,22,32,85,14,14]);
  const out=XLSX.write(wb,{type:"array",bookType:"xlsx",compression:true,bookSST:false});
  return out instanceof Uint8Array?out:new Uint8Array(out);
}
async function sha(bytes:Uint8Array){const d=await crypto.subtle.digest("SHA-256",bytes);return Array.from(new Uint8Array(d)).map((b)=>b.toString(16).padStart(2,"0")).join("");}
async function rpc(url:string,key:string,auth:string,name:string,body:any){return fetch(url+"/rest/v1/rpc/"+name,{method:"POST",headers:{apikey:key,authorization:auth,"Content-Type":"application/json"},body:JSON.stringify(body)});}

Deno.serve(async(req)=>{
  const origin=req.headers.get("origin"), allowed=origin!==null&&origins.has(origin);
  if(req.method==="OPTIONS")return allowed?new Response(null,{status:204,headers:headers(origin)}):respond({success:false,error:"origin_not_allowed"},403,origin);
  if(!allowed)return respond({success:false,error:"origin_not_allowed"},403,origin);
  if(req.method!=="GET"&&req.method!=="POST")return respond({success:false,error:"method_not_allowed"},405,origin);
  const auth=req.headers.get("authorization")?.trim()||"";
  if(!auth.toLowerCase().startsWith("bearer "))return respond({success:false,error:"authentication_required"},401,origin);
  const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!anon)return respond({success:false,error:"service_unavailable"},503,origin);
  let ref="",format="json",action="";
  if(req.method==="GET"){const u=new URL(req.url);ref=(u.searchParams.get("ref")||"").trim().toUpperCase();format=(u.searchParams.get("format")||"json").trim().toLowerCase();}
  else{let b:any;try{b=obj(await req.json());}catch{return respond({success:false,error:"invalid_json"},400,origin);}ref=String(b.ref||"").trim().toUpperCase();format=String(b.format||"xlsx").trim().toLowerCase();action=String(b.action||"").trim().toLowerCase();}
  if(!/^IR-[0-9]{8}-[0-9A-HJKMNP-TV-Z]{6}$/.test(ref))return respond({success:false,error:"invalid_reference"},400,origin);

  if(req.method==="POST"){
    if(action!=="email_download_link"||format!=="xlsx")return respond({success:false,error:"invalid_action"},400,origin);
    const chk=await rpc(url,anon,auth,"get_xlsx_export_payload_by_reference_v1",{p_report_reference:ref});
    if(chk.status===401||chk.status===403)return respond({success:false,error:"authentication_required"},403,origin);
    if(!chk.ok)return respond({success:false,error:"report_not_available"},404,origin);
    const ur=await fetch(url+"/auth/v1/user",{headers:{apikey:anon,authorization:auth}});
    if(!ur.ok)return respond({success:false,error:"authentication_required"},403,origin);
    const email=txt(obj(await ur.json()).email);if(!email)return respond({success:false,error:"email_not_available"},400,origin);
    const rk=Deno.env.get("RESEND_API_KEY"),from=Deno.env.get("REPORT_DELIVERY_FROM_EMAIL")||Deno.env.get("REQUEST_NOTIFICATION_FROM_EMAIL")||"InduRadar <onboarding@resend.dev>";
    if(!rk)return respond({success:false,error:"email_not_configured"},503,origin);
    const dl=SITE+"/report/?ref="+encodeURIComponent(ref)+"&download=xlsx";
    const er=await fetch("https://api.resend.com/emails",{method:"POST",headers:{Authorization:"Bearer "+rk,"Content-Type":"application/json"},body:JSON.stringify({from,to:[email],subject:"InduRadar "+ref+" — descargar Excel",text:"Tu Excel de InduRadar está disponible en este enlace seguro:\n"+dl+"\n\nEl acceso requiere iniciar sesión en InduRadar.",html:"<h2>"+ref+"</h2><p>Tu Excel de InduRadar está disponible.</p><p><a href=\""+dl+"\">Descargar Excel</a></p><p>El acceso requiere iniciar sesión en InduRadar.</p>"})});
    if(!er.ok)return respond({success:false,error:"email_delivery_failed"},502,origin);
    const ep=obj(await er.json());return respond({success:true,report_reference:ref,recipient:email,provider_message_id:ep.id||null},200,origin);
  }

  if(!["json","html","xlsx"].includes(format))return respond({success:false,error:"invalid_format"},400,origin);
  if(format==="xlsx"){
    const pr=await rpc(url,anon,auth,"get_xlsx_export_payload_by_reference_v1",{p_report_reference:ref});
    if(pr.status===401||pr.status===403)return respond({success:false,error:"authentication_required"},403,origin);
    if(!pr.ok){
      let detail:any=null;try{detail=await pr.json();}catch{}
      return respond({success:false,error:"xlsx_payload_unavailable",detail:obj(detail)},503,origin);
    }
    let env:any;
    try{env=obj(await pr.json());}catch{return respond({success:false,error:"xlsx_payload_invalid"},503,origin);}
    let bytes:Uint8Array;
    try{bytes=workbook(env);}catch(e){
      return respond({success:false,error:"xlsx_render_failed",detail:String(e?.message||e||"render_failed")},503,origin);
    }
    const filename=txt(env.artifact_filename)||("InduRadar_Datos_"+ref+".xlsx");
    const h=headers(origin,XLSX_MIME);
    h.set("Content-Disposition","attachment; filename=\""+filename.replaceAll("\"","")+"\"");
    h.set("Content-Length",String(bytes.byteLength));
    h.set("X-InduRadar-XLSX-Mode","direct-deterministic-v2");
    return new Response(bytes,{status:200,headers:h});
  }

  const name=format==="html"?"get_web_report_html_delivery_by_reference_v1":"get_web_report_payload_by_reference_v1";
  let up:Response;try{up=await rpc(url,anon,auth,name,{p_report_reference:ref});}catch{return respond({success:false,error:"service_unavailable"},503,origin);}
  if(up.status===401||up.status===403)return respond({success:false,error:"authentication_required"},403,origin);
  if(!up.ok)return respond({success:false,error:"report_not_available"},404,origin);
  let p:any;try{p=await up.json();}catch{return respond({success:false,error:"service_unavailable"},503,origin);}
  if(format==="html"){
    const d=obj(p);if(d.mode==="legacy")return respond({success:false,error:"legacy_report"},409,origin);
    if(d.mode==="blocked")return respond({success:false,error:"canonical_html_required"},503,origin);
    if(d.mode!=="canonical"||typeof d.html!=="string"||!d.html.trim())return respond({success:false,error:"invalid_canonical_html"},503,origin);
    return new Response(d.html,{status:200,headers:headers(origin,"text/html; charset=utf-8")});
  }
  if(!p||typeof p!=="object"||Array.isArray(p))return respond({success:false,error:"invalid_report_payload"},503,origin);
  return new Response(JSON.stringify(p),{status:200,headers:headers(origin)});
});
