// What app.getGPUInfo('basic') says on this computer, and whether shared/power.ts integratedGpu takes it as integrated.
// node_modules/.bin/electron experiments/power/gpu-info.js
const { app, powerMonitor } = require('electron')
app.whenReady().then(async () => {
  const info = await app.getGPUInfo('basic')
  const devices = (info.gpuDevice ?? []).map((d) => ({
    vendorId: d.vendorId,
    deviceId: d.deviceId,
    active: d.active
  }))
  const hex = (n) => '0x' + Number(n).toString(16).padStart(4, '0')
  console.log(
    'devices:',
    devices
      .map((d) => `${hex(d.vendorId)}:${hex(d.deviceId)}${d.active ? ' (active)' : ''}`)
      .join(', ')
  )
  console.log('on battery:', powerMonitor.isOnBatteryPower())
  app.quit()
})
