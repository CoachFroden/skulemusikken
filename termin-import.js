// Reads the published Skulemusikken .xlsx layout locally; no file or names are uploaded.
const MONTHS = ["januar","februar","mars","april","mai","juni","juli","august","september","oktober","november","desember"];
const DAYS = ["søndag","mandag","tirsdag","onsdag","torsdag","fredag","lørdag"];
const clean = v => String(v ?? "").trim().replace(/\s+/g," ");
const normal = v => clean(v).toLocaleLowerCase("nb-NO");
const xml = text => {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Excel-filen inneholder ugyldig XML.");
  return doc;
};
const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const textContent = node => elements(node,"t").map(t=>t.textContent).join("");

async function unzipXlsx(buffer) {
  const data = new Uint8Array(buffer), view = new DataView(buffer);
  const u16 = i => view.getUint16(i,true), u32 = i => view.getUint32(i,true);
  const decoder = new TextDecoder();
  let end = -1;
  for(let i=data.length-22;i>=Math.max(0,data.length-65557);i--) {
    if(u32(i)===0x06054b50 && i+22+u16(i+20)===data.length){end=i;break;}
  }
  if(end<0) throw new Error("Filen er ikke en gyldig .xlsx-fil.");
  const count=u16(end+10), entries=new Map();
  if(count>3000) throw new Error("Excel-filen er for stor.");
  let offset=u32(end+16);
  for(let i=0;i<count;i++){
    if(offset+46>data.length || u32(offset)!==0x02014b50) throw new Error("Ugyldig Excel-arkiv.");
    const size=u32(offset+20), expanded=u32(offset+24), nameLen=u16(offset+28), extra=u16(offset+30), comment=u16(offset+32);
    const name=decoder.decode(data.slice(offset+46,offset+46+nameLen));
    entries.set(name,{size,expanded,method:u16(offset+10),flags:u16(offset+8),local:u32(offset+42)});
    offset+=46+nameLen+extra+comment;
  }
  return async name=>{
    const e=entries.get(name); if(!e)return null;
    if(e.flags&1 || e.expanded>12*1024*1024) throw new Error("Beskyttet eller for stor Excel-fil.");
    if(e.local+30>data.length || u32(e.local)!==0x04034b50) throw new Error("Ugyldig Excel-arkiv.");
    const start=e.local+30+u16(e.local+26)+u16(e.local+28);
    if(start+e.size>data.length)throw new Error("Ufullstendig Excel-fil.");
    const bytes=data.slice(start,start+e.size);
    if(e.method===0)return decoder.decode(bytes);
    if(e.method!==8)throw new Error("Ukjent komprimering i Excel-filen.");
    if(typeof DecompressionStream==="undefined")throw new Error("Bruk en oppdatert nettleser, helst Chrome eller Edge, til Excel-importen.");
    let stream;
    try { stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw")); }
    catch { throw new Error("Denne nettleseren kan ikke lese Excel-filen. Prøv Chrome eller Edge."); }
    const reader=stream.getReader(), chunks=[]; let total=0;
    while(true){const {done,value}=await reader.read(); if(done)break; total+=value.length;
      if(total>12*1024*1024){await reader.cancel();throw new Error("Excel-arket er for stort.");} chunks.push(value);}
    return decoder.decode(await new Blob(chunks).arrayBuffer());
  };
}

export async function readWorkbook(file) {
  if(!/\.xlsx$/i.test(file.name)||file.size>10*1024*1024) throw new Error("Velg en .xlsx-fil på maksimalt 10 MB.");
  const read=await unzipXlsx(await file.arrayBuffer());
  const workbookText=await read("xl/workbook.xml"), relationshipsText=await read("xl/_rels/workbook.xml.rels");
  if(!workbookText||!relationshipsText)throw new Error("Excel-filen mangler arbeidsbok.");
  const workbook=xml(workbookText), relationships=xml(relationshipsText);
  const targets=new Map(elements(relationships,"Relationship").filter(r=>r.getAttribute("TargetMode")!=="External").map(r=>[r.getAttribute("Id"),r.getAttribute("Target")]));
  const sharedText=await read("xl/sharedStrings.xml");
  const shared=sharedText?elements(xml(sharedText),"si").map(textContent):[];
  const sections=[];
  for(const sheet of elements(workbook,"sheet").slice(0,20)){
    const id=sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships","id")||sheet.getAttribute("r:id");
    const target=targets.get(id); if(!target)continue;
    const path=target.startsWith("/")?target.slice(1):"xl/"+target;
    if(!/^xl\/worksheets\/[^/]+\.xml$/.test(path))continue;
    const sheetText=await read(path);
    if(!sheetText)continue;
    const doc=xml(sheetText), rows=elements(doc,"row");
    if(rows.length>5000) throw new Error("Excel-arket har for mange rader.");
    let section=null, month=null;
    for(const row of rows){
      const cells={};
      for(const cell of elements(row,"c")){
        const col=(cell.getAttribute("r")||"").replace(/\d/g,""), type=cell.getAttribute("t"), value=elements(cell,"v")[0]?.textContent;
        if(!/^[A-O]$/.test(col))continue;
        if(type==="s")cells[col]=shared[Number(value)]||"";
        else if(type==="inlineStr")cells[col]=textContent(cell);
        else cells[col]=value||"";
      }
      const heading=normal(cells.A);
      const match=heading.match(/terminliste.*?(haust|høst|vår).*?(20\d{2})/);
      if(match){
        section={sheet:sheet.getAttribute("name"),label:clean(cells.A),season:match[1]==="vår"?"var":"haust",year:Number(match[2]),raw:[]};
        sections.push(section);month=null;continue;
      }
      if(!section)continue;
      const m=MONTHS.indexOf(normal(cells.C));
      if(m>=0){month=m+1;continue;}
      if(!month)continue;
      if(![cells.C,cells.E,cells.G].some(clean) && !clean(cells.B))continue;
      if(![cells.C,cells.E,cells.G].some(clean) && clean(cells.B)) {
        // A date with no activity requires explicit review rather than being silently imported.
      }
      section.raw.push({cells,month,row:Number(row.getAttribute("r"))});
    }
  }
  return sections.filter(s=>s.raw.length);
}

const pad=n=>String(n).padStart(2,"0");
export function dateFor(year,month,day){
  const n=Number(day);
  if(!Number.isInteger(n)||n<1||n>31)return "";
  const date=new Date(Date.UTC(year,month-1,n));
  return date.getUTCMonth()===month-1?year+"-"+pad(month)+"-"+pad(n):"";
}
export function seasonKey(year,season){return year+"-"+season;}
export function seasonForDate(date){return date.slice(0,4)+"-"+(Number(date.slice(5,7))<=7?"var":"haust");}
const weekday=(date)=>DAYS[new Date(date+"T00:00:00Z").getUTCDay()];
const weekdayFromCell=v=>normal(v)==="fredga"?"fredag":normal(v);
function score(section,year){
  return section.raw.filter(({cells,month})=>{
    const d=dateFor(year,month,cells.B);
    return d && weekdayFromCell(cells.A)===weekday(d);
  }).length;
}
export function suggestedYear(section){
  return [section.year,section.year+1,section.year-1,section.year+2].sort((a,b)=>score(section,b)-score(section,a))[0];
}

export function parseSection(section,year){
  const rows=[];
  for(const {cells:c,month,row} of section.raw){
    const warnings=[];
    const monthKey=year+"-"+pad(month);
    const date=dateFor(year,month,c.B);
    const secondary=dateFor(year,month,c.K);
    if(!date) warnings.push("Dato mangler eller er ugyldig.");
    if(date&&DAYS.includes(weekdayFromCell(c.A))&&weekday(date)!==weekdayFromCell(c.A))
      warnings.push("Ukedagen i Excel stemmer ikke med datoen.");
    if(secondary&&secondary!==date) warnings.push("Hovedlisten og vaktlisten har ulike datoer: "+(date||"ukjent")+" / "+secondary+".");
    const activities=[["Hovedkorps",clean(c.C)],["Juniorkorps",clean(c.E)],["Aspirantkorps",clean(c.G)]].filter(x=>x[1]);
    const first=activities[0]?.[1]||"";
    const duty=activities.length>0 && activities.every(([,v])=>/^øving(?:\b|$)/i.test(v));
    const timeMatch=first.match(/(?:\bkl\.?\s*)?(\d{1,2}[:.]\d{2}|\d{1,2}(?=\s*[-–]))\s*(?:[-–]\s*(\d{1,2}(?:[:.]\d{2})?))?/i);
    // Avoid interpreting the day in e.g. "17. mai" as a time.
    const hasTime=timeMatch && (/\bkl\.?\s*/i.test(first)||/semin[ai]r/i.test(first));
    const formatTime=v=>pad(Number(v.split(/[:.]/)[0]))+":"+(v.split(/[:.]/)[1]||"00");
    let title=duty?"Øving":first;
    let time="", details=[];
    if(!activities.length) warnings.push("Aktivitet mangler.");
    if(hasTime){
      time=formatTime(timeMatch[1])+(timeMatch[2]?"–"+formatTime(timeMatch[2]):"");
      title=clean(first.slice(0,timeMatch.index)).replace(/\bkl\.?$/i,"").trim()||first;
      const extra=clean(first.slice(timeMatch.index+timeMatch[0].length));if(extra)details.push(extra);
    }
    if(/^semniar$/i.test(title))title="Seminar";
    for(let i=0;i<activities.length;i++){
      const [label,value]=activities[i];
      if(duty&&normal(value)!=="øving") details.push(label+": "+value);
      else if(!duty&&i>0&&normal(value)!==normal(first)) details.push(label+": "+value);
    }
    const isSeminar=/seminar|semniar/i.test(first);
    const aspirantNote=!duty && /^(ikke seminar|ikkje seminar|seminar\b|øving\b)/i.test(clean(c.H));
    if(aspirantNote) details.push("Aspirantkorps: "+clean(c.H));
    if(!duty&&!date&&/\d/.test(first)) warnings.push("Dato i fritekst må kontrolleres manuelt.");
    if(!duty && activities.length && activities[0][0]!=="Hovedkorps") details.push("Oppført i kolonnen "+activities[0][0]+". Kontroller hvem aktiviteten gjelder.");
    if(duty&&!date)warnings.push("Øving må ha en dato.");
    rows.push({
      row,monthKey,date,kind:duty?"duty":"event",title,time,details:[...new Set(details)].join(" "),
      assignments:duty?{hoved:clean(c.D),junior:clean(c.F),aspirant:clean(c.H),styre:clean(c.I)}:{
        hoved:clean(c.D)||(isSeminar?clean(c.L):""),junior:clean(c.F)||clean(c.M),aspirant:(aspirantNote?"":clean(c.H))||clean(c.N),styre:clean(c.I),
        komite:isSeminar?"":clean(c.L),mat:clean(c.O)
      },
      warnings,include:true
    });
  }
  return rows;
}

const keyTitle=v=>normal(v).normalize("NFKD").replace(/\p{Diacritic}/gu,"").replace(/[^a-z0-9æøå]+/g,"-").replace(/^-|-$/g,"").slice(0,65);
export function prepareImport(rows,key,existing,today){
  const items=[], used=new Set(), entries=[];
  for(const row of rows.filter(r=>r.include)){
    if(!row.title.trim())throw new Error("Rad "+row.row+": aktivitet mangler.");
    if(row.date && (!/^20\d{2}-\d{2}-\d{2}$/.test(row.date)||dateFor(Number(row.date.slice(0,4)),Number(row.date.slice(5,7)),Number(row.date.slice(8)))!==row.date||seasonForDate(row.date)!==key))throw new Error("Rad "+row.row+": datoen er utenfor valgt semester.");
    if(row.kind==="duty"&&!row.date)throw new Error("Rad "+row.row+": øving må ha dato.");
    const monthKey=row.date?row.date.slice(0,7):row.monthKey;
    if(row.kind==="duty"&&used.has(row.date))throw new Error("Flere øvinger på samme dato: "+row.date);
    let id=row.date;
    if(row.kind==="event"){
      const sameTitle=existing.filter(e=>e.kind==="event"&&keyTitle(e.title)===keyTitle(row.title));
      const matched=sameTitle.find(e=>e.date=== (row.date||null) && (e.date||e.monthKey===monthKey));
      // Reuse an existing ID for an unambiguous moved event, but never guess between repeated seminars.
      const uniqueMove=sameTitle.length===1 && rows.filter(r=>r.include&&r.kind==="event"&&keyTitle(r.title)===keyTitle(row.title)).length===1;
      id=matched?.id||(uniqueMove?sameTitle[0].id:null)||"import-"+(row.date||monthKey)+"-"+keyTitle(row.title);
      if(used.has(id))throw new Error("Duplikat av arrangement: "+row.title+" "+(row.date||monthKey));
    }
    used.add(id);
    const item={id,kind:row.kind,date:row.date||null,monthKey,title:row.title.trim(),time:row.time.trim(),details:row.details.trim()};
    items.push(item);entries.push({item,assignments:row.assignments});
  }
  if(!items.length)throw new Error("Velg minst én aktivitet å importere.");
  if(items.length>300)throw new Error("Maksimalt 300 aktiviteter per import.");
  // Preserve history missing in the new file. Private data is never deleted.
  for(const old of existing){
    const when=old.date||(old.monthKey?old.monthKey+"-31":"9999");
    if(when<today&&!used.has(old.id)){items.push(old);used.add(old.id);}
  }
  return {items,entries};
}
