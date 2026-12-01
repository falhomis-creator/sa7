<!--
  WinSW 2.x service definition for the portal backend (used from task T030).
  {{...}} placeholders are filled in by deploy\install.ps1.
  Runs under the Windows account that can read the QNAP share (asked at install time, never stored
  here): the health check and the download centre read the NAS.
-->
<service>
  <id>Sa7Backend</id>
  <name>Sa7 Backend</name>
  <description>Backend of the Sa7 portal: catalogue, playback grants, admin API (managed by WinSW).</description>
  <executable>{{NODE_EXE}}</executable>
  <arguments>--env-file="{{SA7_ROOT}}\.env" "{{SA7_ROOT}}\backend\dist\server.js"</arguments>
  <workingdirectory>{{SA7_ROOT}}\backend</workingdirectory>
  <env name="NODE_NO_WARNINGS" value="1"/>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="5 sec"/>
  <onfailure action="restart" delay="15 sec"/>
  <onfailure action="restart" delay="60 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>15 sec</stoptimeout>
  <logpath>{{SA7_ROOT}}\logs\services</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>5</keepFiles>
  </log>
</service>
