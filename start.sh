K6_INFLUXDB_ORGANIZATION="1" \
K6_INFLUXDB_BUCKET="k6" \
K6_INFLUXDB_TOKEN="uCUTljNVzrbbv-EvIuqhMoENcc5koRIhYnGMWSEHJMHWjcEUriJypmyUeyCVUIJr70_ZWN8fBlcK_nRrdsZquA==" \
K6_INFLUXDB_ADDR="http://influxdb:8086" \
./k6 run Web_Tours_auth.js -o xk6-influxdb