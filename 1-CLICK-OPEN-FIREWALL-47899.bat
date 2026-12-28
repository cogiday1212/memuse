@echo off
rem Run once before sharing MeMuse on the LAN. Asks for Admin, then allows inbound TCP 47899 on Private networks only.
setlocal
title Allow MeMuse on the private network (TCP 47899)
echo [MeMuse] Asking for Admin to add an inbound rule: TCP 47899, Private networks only...
powershell -NoProfile -Command "Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile -ExecutionPolicy Bypass -Command \"Remove-NetFirewallRule -DisplayName ''MeMuse 47899 API'' -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName ''MeMuse 47899 API'' -Direction Inbound -Protocol TCP -LocalPort 47899 -Action Allow -Profile Private; Write-Host ''Done: MeMuse 47899 allowed on Private networks.'' -ForegroundColor Green; Pause\"'"
