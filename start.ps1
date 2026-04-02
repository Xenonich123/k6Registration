$env:K6_INFLUXDB_ORGANIZATION = "1"
$env:K6_INFLUXDB_BUCKET = "k6"
$env:K6_INFLUXDB_TOKEN = "uCUTljNVzrbbv-EvIuqhMoENcc5koRIhYnGMWSEHJMHWjcEUriJypmyUeyCVUIJr70_ZWN8fBlcK_nRrdsZquA=="
$env:K6_INFLUXDB_ADDR = "http://localhost:8086/"

k6 run --out influxdb=http://localhost:8086/k6 Web_Tours_auth.js