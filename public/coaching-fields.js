import {esc} from './ui.js';

// Pilihan isian coaching (Peraturan Badan Pengelola No. 15 Tahun 2026), dipakai formulir tautan
// dan portal. Kode dan versinya harus sama dengan lib/coaching.mjs.
export const coachingFormVersion=2;
export const coachingUpdating='Formulir coaching sedang diperbarui. Coba lagi beberapa menit lagi.';
export const sessionTypes=[
  {id:'BERKALA',name:'Berkala',hint:'Rutin, 1 kali setiap 2 bulan.'},
  {id:'INSIDENTAL',name:'Insidental',hint:'Sewaktu-waktu, misalnya kinerja menurun, tidak sesuai SOP, atau perubahan tugas.'}
];
export const coachingBases=[
  {id:'EVALUASI_KINERJA',name:'Evaluasi kinerja'},{id:'OBSERVASI_LAPANGAN',name:'Observasi lapangan'},
  {id:'MASUKAN_PELANGGAN',name:'Masukan pelanggan'},{id:'KEBUTUHAN_KOMPETENSI',name:'Kebutuhan kompetensi'},{id:'LAINNYA',name:'Lainnya'}
];
export const sessionTypeText=code=>sessionTypes.find(type=>type.id===code)?.name||'';
export const coachingBasisText=session=>(session.coaching_basis||[]).map(code=>code==='LAINNYA'&&session.coaching_basis_other?`Lainnya: ${session.coaching_basis_other}`:coachingBases.find(basis=>basis.id===code)?.name||code).join(', ');

export const coachingBasisField=({required=''}={})=>`<fieldset class="coaching-basis full" data-coaching-basis><legend>Dasar coaching${required}</legend><p class="hint">Boleh pilih lebih dari satu.</p><div class="coaching-options">${coachingBases.map(basis=>`<label class="coaching-option"><input type="checkbox" name="coaching_basis[]" value="${basis.id}"><span>${esc(basis.name)}</span></label>`).join('')}</div><label class="field" data-basis-other hidden><span>Sebutkan dasar lainnya${required}</span><input type="text" name="coaching_basis_other" maxlength="200" disabled></label></fieldset>`;

// Kotak centang tidak punya "wajib pilih minimal satu" bawaan, jadi pesannya dipasang di kotak pertama.
export function setupCoachingBasis(root){
  const group=root.querySelector('[data-coaching-basis]'),boxes=[...group.querySelectorAll('[type=checkbox]')],other=group.querySelector('[data-basis-other]'),input=other.querySelector('input');
  const update=()=>{
    const more=boxes.find(box=>box.value==='LAINNYA').checked;
    boxes[0].setCustomValidity(boxes.some(box=>box.checked)?'':'Pilih minimal satu dasar coaching.');
    other.hidden=!more;input.disabled=!more;input.required=more;
  };
  group.addEventListener('change',update);update();
}
// Tanggal penyelesaian dan monitoring tidak boleh sebelum tanggal sesi.
export function setupCoachingDates(root,held){
  const update=()=>{for(const name of ['due_on','next_monitoring_on'])root.querySelector(`[name=${name}]`).min=held.value.slice(0,10);};
  held.addEventListener('change',update);update();
}
