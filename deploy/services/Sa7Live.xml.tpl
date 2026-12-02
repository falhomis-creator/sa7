<!--
  WinSW 2.x service definition for the live encoder (deploy\live\encoder.mjs): one ffmpeg per live
  channel, from its capture device to its playlist in the live folder.
  {{...}} placeholders are filled in by deploy\live\install-live.ps1.
  Runs under the Windows account given at registration (the same account as the other two services:
  the one the capture devices are used with). Stopping it stops the channels; deploy.ps1 never
  touches it, so a deploy of the portal does not cut the channels.
-->
<service>
  <id>Sa7Live</id>
  <name>Sa7 Live</name>
  <description>Live channels of the Sa7 portal: one ffmpeg per capture device, restarted when it falls (managed by WinSW).</description>
  <executable>{{NODE_EXE}}</executable>
  <arguments>"{{SA7_ROOT}}\deploy\live\encoder.mjs" --config "{{SA7_ROOT}}\live-encoders.json" --status "{{SA7_ROOT}}\data\live-status.json" --logs "{{SA7_ROOT}}\logs\live"</arguments>
  <workingdirectory>{{SA7_ROOT}}</workingdirectory>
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
