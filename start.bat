@echo off
set K6_INFLUXDB_ADDR=http://localhost:8086
set K6_INFLUXDB_ORGANIZATION=1
set K6_INFLUXDB_BUCKET=k6
set K6_INFLUXDB_TOKEN=uCUTljNVzrbbv-EvIuqhMoENcc5koRIhYnGMWSEHJMHWjcEUriJypmyUeyCVUIJr70_ZWN8fBlcK_nRrdsZquA==

.\k6.exe run -o xk6-influxdb Web_Tours_auth.js
pause