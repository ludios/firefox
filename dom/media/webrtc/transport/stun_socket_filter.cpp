/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */
#include "stun_socket_filter.h"

#include <iomanip>
#include <set>

// clang-format off
// For Windows builds, nr_api.h needs to appear before
// mozilla/net/DNS.h
#include "nr_api.h"
// clang-format on

#include "logging.h"
#include "mozilla/Attributes.h"
#include "mozilla/IceServerParser.h"
#include "mozilla/net/DNS.h"
#include "nr_socket_prsock.h"
#include "stun.h"
#include "transport_addr.h"

namespace {

MOZ_MTLOG_MODULE("mtransport")

class NetAddrCompare {
 public:
  bool operator()(const mozilla::net::NetAddr& lhs,
                  const mozilla::net::NetAddr& rhs) const {
    if (lhs.raw.family != rhs.raw.family) {
      return lhs.raw.family < rhs.raw.family;
    }

    switch (lhs.raw.family) {
      case AF_INET:
        if (lhs.inet.port != rhs.inet.port) {
          return lhs.inet.port < rhs.inet.port;
        }
        return lhs.inet.ip < rhs.inet.ip;
      case AF_INET6:
        if (lhs.inet6.port != rhs.inet6.port) {
          return lhs.inet6.port < rhs.inet6.port;
        }
        return memcmp(&lhs.inet6.ip, &rhs.inet6.ip, sizeof(lhs.inet6.ip)) < 0;
      default:
        MOZ_ASSERT(false);
    }
    return false;
  }
};

class PendingSTUNRequest {
 public:
  PendingSTUNRequest(const mozilla::net::NetAddr& netaddr, const UINT12& id)
      : id_(id), net_addr_(netaddr), is_id_set_(true) {}

  MOZ_IMPLICIT PendingSTUNRequest(const mozilla::net::NetAddr& netaddr)
      : id_(), net_addr_(netaddr), is_id_set_(false) {}

  bool operator<(const PendingSTUNRequest& rhs) const {
    if (NetAddrCompare()(net_addr_, rhs.net_addr_)) {
      return true;
    }

    if (NetAddrCompare()(rhs.net_addr_, net_addr_)) {
      return false;
    }

    if (!is_id_set_ && !rhs.is_id_set_) {
      // PendingSTUNRequest can be stored to set only when it has id,
      // so comparing two PendingSTUNRequst without id is not going
      // to happen.
      MOZ_CRASH();
    }

    if (!(is_id_set_ && rhs.is_id_set_)) {
      // one of operands doesn't have id, ignore the difference.
      return false;
    }

    return memcmp(id_.octet, rhs.id_.octet, sizeof(id_.octet)) < 0;
  }

 private:
  const UINT12 id_;
  const mozilla::net::NetAddr net_addr_;
  const bool is_id_set_;
};

static uint16_t GetPortInfallible(const mozilla::net::NetAddr& aAddr) {
  uint16_t result = 0;
  (void)aAddr.GetPort(&result);
  return result;
}

static std::ostream& operator<<(std::ostream& aStream, UINT12 aId) {
  for (int octet : aId.octet) {
    aStream << std::hex << std::setfill('0') << std::setw(2) << octet;
  }
  return aStream;
}

class STUNUDPSocketFilter : public nsISocketFilter {
 public:
  STUNUDPSocketFilter() = default;

  // Allocated/freed and used on the PBackground IPC thread
  NS_DECL_ISUPPORTS
  NS_DECL_NSISOCKETFILTER

 private:
  virtual ~STUNUDPSocketFilter() = default;

  bool filter_incoming_packet(const mozilla::net::NetAddr* remote_addr,
                              const uint8_t* data, uint32_t len);

  bool filter_outgoing_packet(const mozilla::net::NetAddr* remote_addr,
                              const uint8_t* data, uint32_t len);

  std::set<mozilla::net::NetAddr, NetAddrCompare> white_list_;
  std::set<PendingSTUNRequest> pending_requests_;
  std::set<PendingSTUNRequest> response_allowed_;
};

NS_IMPL_ISUPPORTS(STUNUDPSocketFilter, nsISocketFilter)

NS_IMETHODIMP
STUNUDPSocketFilter::FilterPacket(const mozilla::net::NetAddr* remote_addr,
                                  const uint8_t* data, uint32_t len,
                                  int32_t direction, bool* result) {
  switch (direction) {
    case nsISocketFilter::SF_INCOMING:
      *result = filter_incoming_packet(remote_addr, data, len);
      break;
    case nsISocketFilter::SF_OUTGOING:
      *result = filter_outgoing_packet(remote_addr, data, len);
      break;
    default:
      MOZ_CRASH("Unknown packet direction");
  }
  return NS_OK;
}

bool STUNUDPSocketFilter::filter_incoming_packet(
    const mozilla::net::NetAddr* remote_addr, const uint8_t* data,
    uint32_t len) {
  // Check white list
  if (white_list_.find(*remote_addr) != white_list_.end()) {
    MOZ_MTLOG(ML_DEBUG, __func__ << this << " Address in whitelist: "
                                 << remote_addr->ToString() << ":"
                                 << GetPortInfallible(*remote_addr));
    return true;
  }

  // If it is a STUN response message and we can match its id with one of the
  // pending requests, we can add this address into whitelist.
  if (nr_is_stun_response_message(
          reinterpret_cast<UCHAR*>(const_cast<uint8_t*>(data)), len)) {
    const nr_stun_message_header* msg =
        reinterpret_cast<const nr_stun_message_header*>(data);
    PendingSTUNRequest pending_req(*remote_addr, msg->id);
    std::set<PendingSTUNRequest>::iterator it =
        pending_requests_.find(pending_req);
    if (it != pending_requests_.end()) {
      pending_requests_.erase(it);
      response_allowed_.erase(pending_req);
      white_list_.insert(*remote_addr);
      MOZ_MTLOG(ML_DEBUG, __func__ << this
                                   << " Allowing known STUN response, "
                                      "remembering address in whitelist: "
                                   << remote_addr->ToString() << ":"
                                   << GetPortInfallible(*remote_addr)
                                   << " id=" << msg->id);
      return true;
    }
  }
  // If it's an incoming STUN request we let it pass and add it to the list of
  // pending response for white listing once we answer.
  if (nr_is_stun_request_message(
          reinterpret_cast<UCHAR*>(const_cast<uint8_t*>(data)), len)) {
    const nr_stun_message_header* msg =
        reinterpret_cast<const nr_stun_message_header*>(data);
    response_allowed_.insert(PendingSTUNRequest(*remote_addr, msg->id));
    MOZ_MTLOG(
        ML_DEBUG,
        __func__ << this
                 << " Allowing STUN request, will allow packets in return: "
                 << remote_addr->ToString() << ":"
                 << GetPortInfallible(*remote_addr) << " id=" << msg->id);
    return true;
  }
  // Lastly if we have send a STUN request to the destination of this
  // packet we allow it to send us anything back in case it's for example a
  // DTLS message (but we don't white list).
  std::set<PendingSTUNRequest>::iterator it =
      pending_requests_.find(PendingSTUNRequest(*remote_addr));
  if (it != pending_requests_.end()) {
    MOZ_MTLOG(
        ML_DEBUG,
        __func__
            << this
            << " Allowing packet from source while waiting for a response: "
            << remote_addr->ToString() << ":"
            << GetPortInfallible(*remote_addr));
    return true;
  }

  MOZ_MTLOG(
      ML_DEBUG,
      __func__
          << " Disallowing packet that is neither a STUN request or response: "
          << remote_addr->ToString() << ":" << GetPortInfallible(*remote_addr));
  return false;
}

bool STUNUDPSocketFilter::filter_outgoing_packet(
    const mozilla::net::NetAddr* remote_addr, const uint8_t* data,
    uint32_t len) {
  // Reject destination ports that are not allowed for webrtc, before the white
  // list check; an address can only get white listed through a STUN exchange
  // that had to pass this check first. NrUdpSocketIpc applies the same
  // restriction in the sending process, so reaching this point means that
  // process bypassed it.
  if (!mozilla::IsWebrtcPortAllowed(GetPortInfallible(*remote_addr))) {
    MOZ_MTLOG(ML_ERROR, __func__ << this
                                 << " Disallowing packet to a port that is not "
                                    "allowed for webrtc: "
                                 << remote_addr->ToString() << ":"
                                 << GetPortInfallible(*remote_addr));
    return false;
  }

  // Check white list
  if (white_list_.find(*remote_addr) != white_list_.end()) {
    MOZ_MTLOG(ML_DEBUG, __func__ << this << " Address in whitelist: "
                                 << remote_addr->ToString() << ":"
                                 << GetPortInfallible(*remote_addr));
    return true;
  }

  // Check if it is a stun packet. If yes, we put it into a pending list and
  // wait for response packet.
  if (nr_is_stun_request_message(
          reinterpret_cast<UCHAR*>(const_cast<uint8_t*>(data)), len)) {
    const nr_stun_message_header* msg =
        reinterpret_cast<const nr_stun_message_header*>(data);
    pending_requests_.insert(PendingSTUNRequest(*remote_addr, msg->id));
    MOZ_MTLOG(
        ML_DEBUG,
        __func__ << this
                 << " Allowing STUN request, will allow packets in return: "
                 << remote_addr->ToString() << ":"
                 << GetPortInfallible(*remote_addr) << " id=" << msg->id);
    return true;
  }

  // If it is a stun response packet, and we had received the request before, we
  // can allow it packet to pass filter.
  if (nr_is_stun_response_message(
          reinterpret_cast<UCHAR*>(const_cast<uint8_t*>(data)), len)) {
    const nr_stun_message_header* msg =
        reinterpret_cast<const nr_stun_message_header*>(data);
    std::set<PendingSTUNRequest>::iterator it =
        response_allowed_.find(PendingSTUNRequest(*remote_addr, msg->id));
    if (it != response_allowed_.end()) {
      white_list_.insert(*remote_addr);
      response_allowed_.erase(it);
      MOZ_MTLOG(ML_DEBUG, __func__ << this
                                   << " Allowing known STUN response, "
                                      "remembering address in whitelist: "
                                   << remote_addr->ToString() << ":"
                                   << GetPortInfallible(*remote_addr)
                                   << " id=" << msg->id);
      return true;
    }

    MOZ_MTLOG(ML_DEBUG,
              __func__ << this << " Disallowing unknown STUN response: "
                       << remote_addr->ToString() << ":"
                       << GetPortInfallible(*remote_addr) << " id=" << msg->id);
    return false;
  }

  MOZ_MTLOG(
      ML_DEBUG,
      __func__
          << " Disallowing packet that is neither a STUN request or response: "
          << remote_addr->ToString() << ":" << GetPortInfallible(*remote_addr));
  return false;
}

}  // anonymous namespace

NS_IMPL_ISUPPORTS(nsStunUDPSocketFilterHandler, nsISocketFilterHandler)

NS_IMETHODIMP nsStunUDPSocketFilterHandler::NewFilter(
    nsISocketFilter** result) {
  nsISocketFilter* ret = new STUNUDPSocketFilter();
  NS_ADDREF(*result = ret);
  return NS_OK;
}
