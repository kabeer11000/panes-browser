import { privateBytes } from '../../Software/panes/src/main/processMemory'
console.log(
  'self',
  (privateBytes(process.pid) / 1048576).toFixed(1),
  'MB',
  'bad pid',
  privateBytes(999999)
)
