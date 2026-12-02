@echo off
rem ==========================================================================
rem  Sa7 live channel live1: one capture device, written to C:\media\30-11-2025\live\live1.m3u8
rem  The same ffmpeg command OSCastPro ran, one channel per file, in a loop:
rem  whenever ffmpeg ends, for any reason, it is started again 10 seconds later.
rem  Started with the server by Task Scheduler (deploy\live\install-live-tasks.ps1).
rem  To try it by hand: double-click it. Ctrl+C, then Y, stops it.
rem  Copy it to C:\Sa7Live\<name>.bat, set NAME, and put the two device names as
rem  "ffmpeg2.exe -list_devices true -f dshow -i dummy" prints them (Alternative name).
rem  Channel names must not begin with one another (live1 and live12 would
rem  write over each other's segments).
rem ==========================================================================
setlocal
set "NAME=live1"
set "FFMPEG=C:\Windows\bioslib86\libx\ffmpeg2.exe"
set "OUT=C:\media\30-11-2025\live"
set "LOGDIR=C:\Sa7Live\logs"
rem  fatal = ffmpeg writes almost nothing (safe for the disk). Put error here for a
rem  while when a channel does not start, to read why in %NAME%-ffmpeg.log.
set "LOGLEVEL=fatal"

if not exist "%LOGDIR%" mkdir "%LOGDIR%"
set "LOG=%LOGDIR%\%NAME%.log"

:again
if exist "%LOG%" for %%F in ("%LOG%") do if %%~zF GTR 1048576 move /y "%LOG%" "%LOG%.old" >nul
echo %date% %time% starting %NAME% >> "%LOG%"
rem  the list and the segments of the run before: a new run counts from 0 again
del /q "%OUT%\%NAME%.m3u8" 2>nul
del /q "%OUT%\%NAME%*.ts" 2>nul

"%FFMPEG%" -nostdin -hide_banner -loglevel %LOGLEVEL% -threads 0 -strict 2 -thread_queue_size 512 -f dshow -rtbufsize 1500M -i video="PUT THE VIDEO DEVICE HERE":audio="PUT THE AUDIO DEVICE HERE" -map 0:v:0 -map 0:a:0 -c:v libx264 -async 30 -framerate 24 -c:a aac -ar 48000 -filter:v:0 scale=w=750:h=480,setdar=16/9 -minrate:v:0 400k -maxrate:v:0 600k -bufsize:v:0 550k -b:a:0 128k -hls_segment_type mpegts -var_stream_map "v:0,a:0,name:240p" -movflags faststart -preset veryfast -pix_fmt yuv420p -f hls -hls_time 10 -hls_list_size 6 -hls_init_time 10 -hls_flags delete_segments "%OUT%\%NAME%.m3u8" 2> "%LOGDIR%\%NAME%-ffmpeg.log"

echo %date% %time% %NAME% ended, code %errorlevel%. Starting again in 10 seconds >> "%LOG%"
ping -n 11 127.0.0.1 >nul
goto again
