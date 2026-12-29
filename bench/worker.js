'use strict'
const fs = require('node:fs')
const options = JSON.parse(process.argv[2])
process.chdir(options.root)
require(options.engine === 'metro' ? './stock' : '../build/src/expo')
  .buildExpo(options)
  .then(
    (stats) => {
      fs.writeFileSync(options.output + '.json', JSON.stringify(stats))
      console.log(stats)
    },
    (err) => {
      console.error(err)
      process.exitCode = 1
    },
  )
