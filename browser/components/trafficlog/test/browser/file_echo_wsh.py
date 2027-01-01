from mod_pywebsocket import msgutil


def web_socket_do_extra_handshake(request):
    pass


def web_socket_transfer_data(request):
    request.ws_stream.send_ping(b"")
    while not request.client_terminated:
        message = msgutil.receive_message(request)
        if message is None:
            break
        msgutil.send_message(request, message, binary=isinstance(message, bytes))
