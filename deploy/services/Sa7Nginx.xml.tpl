<!--
  WinSW 2.x service definition for nginx (used from task T030).
  {{...}} placeholders are filled in by deploy\install.ps1. SA7_ROOT_FWD is the root with forward slashes.
  Stopping uses "nginx -s quit" so open downloads finish instead of being cut.
  Runs under the Windows account that can read the QNAP share (asked at install time, never stored
  here): nginx reads NAS files directly through /_nas/ (decision a1).
-->
<service>
  <id>Sa7Nginx</id>
  <name>Sa7 Nginx</name>
  <description>Front web server of the Sa7 portal: port 8088 while testing, 80 after the switch (managed by WinSW).</description>
  <executable>{{SA7_ROOT}}\nginx\nginx.exe</executable>
  <arguments>-p {{SA7_ROOT_FWD}}/nginx/ -c conf/nginx.conf</arguments>
  <stopexecutable>{{SA7_ROOT}}\nginx\nginx.exe</stopexecutable>
  <stoparguments>-p {{SA7_ROOT_FWD}}/nginx/ -c conf/nginx.conf -s quit</stoparguments>
  <workingdirectory>{{SA7_ROOT}}\nginx</workingdirectory>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="5 sec"/>
  <onfailure action="restart" delay="15 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>60 sec</stoptimeout>
  <logpath>{{SA7_ROOT}}\logs\services</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>5</keepFiles>
  </log>
</service>
