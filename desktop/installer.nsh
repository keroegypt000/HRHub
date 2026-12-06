; صفحة اختيار قاعدة البيانات أثناء التسطيب (زي BioTime):
; القاعدة الافتراضية المدمجة أو Microsoft SQL Server — تظهر دائمًا حتى لو SQL Server مش متسطب.
; الاختيار يتكتب في C:\ProgramData\HRHub\db-choice.txt والبرنامج يقرأه أول ما يفتح.
!ifndef BUILD_UNINSTALLER
!include MUI2.nsh
!include nsDialogs.nsh
!include LogicLib.nsh

Var AdamasDbChoice
Var AdamasDbDefault
Var AdamasDbSql

!macro customPageAfterChangeDir
  Page custom AdamasDbPageCreate AdamasDbPageLeave
!macroend

Function AdamasDbPageCreate
  !insertmacro MUI_HEADER_TEXT "قاعدة البيانات — Database" "اختر أين يحفظ ADAMAS بياناته"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateRadioButton} 0 4u 100% 14u "القاعدة الافتراضية المدمجة (Built-in database) — موصى بها"
  Pop $AdamasDbDefault
  ${NSD_CreateLabel} 14u 20u 94% 22u "لا تحتاج تسطيب أي برنامج آخر. عند تحديث نسخة موجودة يفضل البرنامج على نفس قاعدة البيانات الحالية."
  Pop $0

  ${NSD_CreateRadioButton} 0 50u 100% 14u "Microsoft SQL Server"
  Pop $AdamasDbSql
  ${NSD_CreateLabel} 14u 66u 94% 44u "الربط على SQL Server متسطب على الجهاز ده أو على سيرفر في الشبكة. أول ما البرنامج يفتح هتظهر شاشة تكتب فيها اسم السيرفر واسم القاعدة وبيانات الدخول، وتقدر تنقل بياناتك الحالية عليه. لو SQL Server لسه مش متسطب، اختاره برضه وكمّل بعد ما تسطبه."
  Pop $0

  ${If} $AdamasDbChoice == "mssql"
    ${NSD_Check} $AdamasDbSql
  ${Else}
    ${NSD_Check} $AdamasDbDefault
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function AdamasDbPageLeave
  ${NSD_GetState} $AdamasDbSql $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $AdamasDbChoice "mssql"
  ${Else}
    StrCpy $AdamasDbChoice "sqlite"
  ${EndIf}
FunctionEnd

!macro customInstall
  ${If} $AdamasDbChoice != ""
    ReadEnvStr $1 PROGRAMDATA
    CreateDirectory "$1\HRHub"
    FileOpen $2 "$1\HRHub\db-choice.txt" w
    FileWrite $2 $AdamasDbChoice
    FileClose $2
  ${EndIf}
!macroend
!endif
