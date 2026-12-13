' SPOOLROOM Roku channel: a read-only, big-screen dashboard.
'
' The main thread only owns the screen. Everything visible lives in
' MainScene (render thread); all network and registry work runs in ApiTask
' (its own thread), because roUrlTransfer and ParseJson belong in a Task.

sub Main()
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.SetMessagePort(port)
    scene = screen.CreateScene("MainScene")
    screen.Show()
    ' MainScene sets exitApp when the user confirms "Exit" (Back is handled in the scene).
    scene.ObserveField("exitApp", port)

    while true
        msg = wait(0, port)
        msgType = type(msg)
        if msgType = "roSGScreenEvent"
            if msg.IsScreenClosed() then return
        else if msgType = "roSGNodeEvent"
            if msg.GetField() = "exitApp" and msg.GetData() = true
                screen.Close()
                return
            end if
        end if
    end while
end sub
