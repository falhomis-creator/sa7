<!--
  WinSW 2.x service definition for Jellyfin (task T015).
  Generated into C:\Sa7Portal\services\Sa7Jellyfin\Sa7Jellyfin.xml by deploy\verify\gate-jellyfin-service.ps1.
  {{...}} placeholders are filled in by that script. The Windows account is set at install time
  (WinSW asks for it), so no password is stored in this file.
-->
<service>
  <id>Sa7Jellyfin</id>
  <name>Sa7 Jellyfin</name>
  <description>Jellyfin media server behind the Sa7 portal (managed by WinSW).</description>
  <executable>{{JELLYFIN_EXE}}</executable>
  <arguments>{{JELLYFIN_ARGS}}</arguments>
  <workingdirectory>{{JELLYFIN_DIR}}</workingdirectory>
  <startmode>Automatic</startmode>
  <onfailure action="restart" delay="10 sec"/>
  <onfailure action="restart" delay="30 sec"/>
  <onfailure action="restart" delay="60 sec"/>
  <resetfailure>1 hour</resetfailure>
  <stoptimeout>30 sec</stoptimeout>
  <logpath>{{LOG_DIR}}</logpath>
  <log mode="roll-by-size">
    <sizeThreshold>10240</sizeThreshold>
    <keepFiles>5</keepFiles>
  </log>
</service>
