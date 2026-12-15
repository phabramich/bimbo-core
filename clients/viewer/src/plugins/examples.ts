import { t as tx } from '../i18n';
import { Kind, type Plugin } from './definition';

export const examples: Plugin[] = [
  {
    id: 'sample-areas',
    title: tx('Room areas'),
    description: tx('Filter rooms by area. Click any result to locate the room.'),
    fields: [
      { id: 'min', label: tx('Minimum, m²'), type: Kind.Number, min: 0, default: 0 },
      {
        id: 'max',
        label: tx('Maximum, m²'),
        type: Kind.Range,
        min: 1,
        max: 150,
        step: 1,
        default: 65,
      },
      { id: 'level', label: tx('Current storey only'), type: Kind.Check },
    ],
    actions: [
      {
        id: 'analyze',
        label: tx('Calculate areas'),
        code: `
const { rooms } = await bim.report('coordination');
const found = rooms.filter(r => r.areaM2 >= values.min && r.areaM2 <= values.max &&
  (!values.level || r.storeyId === bim.storey?.id)).sort((a,b) => b.areaM2 - a.areaM2);
const total = found.reduce((sum, r) => sum + r.areaM2, 0);
return {
  metrics: [
    {label:'${tx('Rooms')}',value:found.length},
    {label:'${tx('Area')}',value:total.toFixed(2)+' ${tx('m²')}'}
  ],
  rows:found.slice(0,200).map(r=>({id:r.id,label:r.name,value:r.areaM2.toFixed(2)+' ${tx('m²')}'}))
};`.trim(),
      },
    ],
  },
  {
    id: 'sample-height',
    title: tx('Wall height'),
    description: tx('Pick a wall and set the height change in metres.'),
    fields: [
      { id: 'wall', label: tx('Wall'), type: Kind.Entity },
      {
        id: 'delta',
        label: tx('Change, m'),
        type: Kind.Number,
        step: 0.05,
        default: 0.15,
      },
    ],
    actions: [
      {
        id: 'adjust',
        label: tx('Preview adjustment'),
        code: `
if (!values.wall) throw Error('${tx('Pick a wall')}');
const {entity} = await bim.inspect(values.wall);
if (entity.type !== 'Wall') throw Error('${tx('Select a wall')}');
return {
  message:entity.name,
  metrics:[{label:'Δ',value:values.delta+' ${tx('m')}'}],
  intent:{type:'pushPullEntity',entityId:entity.id,deltaHeight:values.delta}
};`.trim(),
      },
    ],
  },
  {
    id: 'sample-box',
    title: tx('Two-point mass'),
    description: tx('Pick opposite corners on XY at elevation 0.'),
    fields: [
      { id: 'a', label: tx('First corner'), type: Kind.Point, plane: 'XY' },
      { id: 'b', label: tx('Second corner'), type: Kind.Point, plane: 'XY' },
      { id: 'height', label: tx('Height, m'), type: Kind.Number, min: 0.01, default: 3 },
      { id: 'name', label: tx('Name'), type: Kind.Text, default: tx('Mass') },
    ],
    actions: [
      {
        id: 'build',
        label: tx('Preview mass'),
        code: `
if (!values.a || !values.b) throw Error('${tx('Pick two corners')}');
const [x,X] = [values.a[0],values.b[0]].sort((a,b)=>a-b);
const [y,Y] = [values.a[1],values.b[1]].sort((a,b)=>a-b);
const outer = [[x,y],[X,y],[X,Y],[x,Y]];
const ring = z => [...outer,outer[0]].map(p=>[...p,z]);
const low=ring(0), high=ring(values.height);
return {
  metrics:[{label:'${tx('Volume')}',value:((X-x)*(Y-y)*values.height).toFixed(2)+' ${tx('m³')}'}],
  lines:[low,high,...outer.map((_,i)=>[low[i],high[i]])],
  intent:{type:'createMass',name:values.name, form:{mode:'extruded',height:values.height,baseOffset:0,base:{kind:'polygon',outer}}}
};`.trim(),
      },
    ],
  },
];
