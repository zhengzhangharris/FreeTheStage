// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC721Receiver {
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4);
}

/// Agent negotiation with public rules, sealed valuations (commit-reveal) and HBAR escrow.
/// The user's agent opens; rival agents join; every agent bids from its own account and buyer-side
/// bids are backed by escrowed HBAR. The referee settles: pays the seller, refunds the rest,
/// stores grades and mints a minimal ERC-721 "contract NFT" (tokenId = negotiation id) to the seller.
contract Mechanism {
    /// one price unit = 0.01 HBAR. Inside Hedera's EVM msg.value is in tinybars (8 decimals).
    uint256 public constant UNIT = 1e6;

    struct Rules {
        uint32 rounds;
        uint256 minPrice;
        uint256 maxPrice;
        uint256 step;
    }

    struct Negotiation {
        address referee;
        address opener;
        bool openerSells;
        Rules rules;
        address[] parties;
        bool settled;
        bool deal;
        uint256 price;
        address seller;
        address buyer;
        bytes1 sellerGrade;
        bytes1 buyerGrade;
    }

    mapping(uint256 => Negotiation) internal negotiations;
    mapping(uint256 => mapping(address => bytes32)) public commits;
    mapping(uint256 => mapping(address => uint256)) public escrow;
    mapping(uint256 => mapping(address => bool)) public revealed;
    uint256 public count;

    string public constant name = "Arena Deal";
    string public constant symbol = "DEAL";
    mapping(uint256 => address) private _owners;
    mapping(address => uint256) public balanceOf;
    mapping(uint256 => address) public getApproved;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    event Opened(uint256 indexed id, address indexed opener, bool openerSells, address referee, Rules rules);
    event Joined(uint256 indexed id, address indexed agent);
    event Committed(uint256 indexed id, address indexed party, bytes32 commitment);
    event Bid(uint256 indexed id, uint8 round, address indexed bidder, uint256 price, uint256 escrowed);
    event Settled(uint256 indexed id, bool deal, uint256 price, address seller, address buyer, bytes1 sellerGrade, bytes1 buyerGrade);
    event Paid(uint256 indexed id, address indexed to, uint256 amount);
    event RevenueReported(uint256 indexed id, uint256 amount, uint256 sellerShare, uint256 buyerShare);
    event Revealed(uint256 indexed id, address indexed party, uint256 value);
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    function open(bool sells, address referee, Rules calldata rules, bytes32 commitment) external returns (uint256 id) {
        require(rules.minPrice <= rules.maxPrice && rules.rounds > 0, "bad rules");
        id = ++count;
        Negotiation storage n = negotiations[id];
        (n.referee, n.opener, n.openerSells, n.rules) = (referee, msg.sender, sells, rules);
        emit Opened(id, msg.sender, sells, referee, rules);
        _join(id, commitment);
    }

    function join(uint256 id, bytes32 commitment) external {
        require(negotiations[id].opener != address(0) && msg.sender != negotiations[id].opener, "bad join");
        _join(id, commitment);
        emit Joined(id, msg.sender);
    }

    function _join(uint256 id, bytes32 c) private {
        Negotiation storage n = negotiations[id];
        require(!n.settled, "settled");
        require(commits[id][msg.sender] == 0, "committed");
        commits[id][msg.sender] = c;
        n.parties.push(msg.sender);
        emit Committed(id, msg.sender, c);
    }

    function isBuyer(uint256 id, address a) public view returns (bool) {
        Negotiation storage n = negotiations[id];
        return (a == n.opener) != n.openerSells;
    }

    /// buyer-side bids must be fully backed: escrow (topped up by msg.value) >= price * UNIT
    function bid(uint256 id, uint8 round, uint256 price) external payable {
        Negotiation storage n = negotiations[id];
        require(!n.settled, "settled");
        require(commits[id][msg.sender] != 0, "not a party");
        require(round >= 1 && round <= n.rules.rounds, "bad round");
        require(price >= n.rules.minPrice && price <= n.rules.maxPrice, "price out of range");
        if (isBuyer(id, msg.sender)) {
            escrow[id][msg.sender] += msg.value;
            require(escrow[id][msg.sender] >= price * UNIT, "escrow too low");
        } else require(msg.value == 0, "sellers escrow nothing");
        emit Bid(id, round, msg.sender, price, escrow[id][msg.sender]);
    }

    function settle(uint256 id, address winner, bool deal, uint256 price, bytes1 sellerGrade, bytes1 buyerGrade) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        require(!n.settled, "settled");
        require(_isGrade(sellerGrade) && _isGrade(buyerGrade), "bad grade");
        n.settled = true;
        if (deal) {
            require(winner != n.opener && commits[id][winner] != 0, "bad winner");
            require(price >= n.rules.minPrice && price <= n.rules.maxPrice, "price out of range");
            (n.seller, n.buyer) = n.openerSells ? (n.opener, winner) : (winner, n.opener);
            require(escrow[id][n.buyer] >= price * UNIT, "escrow too low");
            escrow[id][n.buyer] -= price * UNIT;
            _pay(id, n.seller, price * UNIT);
            _owners[id] = n.seller;
            balanceOf[n.seller]++;
            emit Transfer(address(0), n.seller, id);
        }
        (n.deal, n.price, n.sellerGrade, n.buyerGrade) = (deal, deal ? price : 0, sellerGrade, buyerGrade);
        emit Settled(id, deal, n.price, n.seller, n.buyer, sellerGrade, buyerGrade);
        for (uint256 i; i < n.parties.length; i++) {
            address a = n.parties[i];
            uint256 left = escrow[id][a];
            if (left > 0) {
                escrow[id][a] = 0;
                _pay(id, a, left);
            }
        }
    }

    function _pay(uint256 id, address to, uint256 amount) private {
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "payment failed");
        emit Paid(id, to, amount);
    }

    function reveal(uint256 id, uint256 value, bytes32 salt) external {
        require(negotiations[id].settled, "not settled");
        require(!revealed[id][msg.sender] && commitment(value, salt) == commits[id][msg.sender], "bad reveal");
        revealed[id][msg.sender] = true;
        emit Revealed(id, msg.sender, value);
    }

    /// MOCK Moment oracle: the referee reports event revenue; the split follows the deal (seller gets the price first,
    /// the rest goes to the buyer). Only an event is emitted, no funds move.
    function reportRevenue(uint256 id, uint256 amount) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        require(n.deal, "no deal");
        uint256 sellerShare = amount < n.price ? amount : n.price;
        emit RevenueReported(id, amount, sellerShare, amount - sellerShare);
    }

    function get(uint256 id) external view returns (Negotiation memory) {
        return negotiations[id];
    }

    function commitment(uint256 value, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(value, salt));
    }

    function _isGrade(bytes1 g) private pure returns (bool) {
        return g == "A" || g == "B" || g == "C";
    }

    // ---------- minimal ERC-721 ----------

    function supportsInterface(bytes4 i) external pure returns (bool) {
        return i == 0x01ffc9a7 || i == 0x80ac58cd || i == 0x5b5e139f;
    }

    function ownerOf(uint256 t) public view returns (address o) {
        o = _owners[t];
        require(o != address(0), "no token");
    }

    function approve(address to, uint256 t) external {
        address o = ownerOf(t);
        require(msg.sender == o || isApprovedForAll[o][msg.sender], "not allowed");
        getApproved[t] = to;
        emit Approval(o, to, t);
    }

    function setApprovalForAll(address op, bool ok) external {
        isApprovedForAll[msg.sender][op] = ok;
        emit ApprovalForAll(msg.sender, op, ok);
    }

    function transferFrom(address from, address to, uint256 t) public {
        require(from == ownerOf(t) && to != address(0), "bad transfer");
        require(msg.sender == from || msg.sender == getApproved[t] || isApprovedForAll[from][msg.sender], "not allowed");
        delete getApproved[t];
        balanceOf[from]--;
        balanceOf[to]++;
        _owners[t] = to;
        emit Transfer(from, to, t);
    }

    function safeTransferFrom(address from, address to, uint256 t) external {
        safeTransferFrom(from, to, t, "");
    }

    function safeTransferFrom(address from, address to, uint256 t, bytes memory data) public {
        transferFrom(from, to, t);
        require(to.code.length == 0 || IERC721Receiver(to).onERC721Received(msg.sender, from, t, data) == 0x150b7a02, "unsafe recipient");
    }

    /// on-chain JSON: parties, price, rules hash, grades
    function tokenURI(uint256 t) external view returns (string memory) {
        ownerOf(t);
        Negotiation storage n = negotiations[t];
        return string.concat(
            'data:application/json;utf8,{"name":"Arena Deal ', _dec(t),
            '","negotiation":', _dec(t),
            ',"seller":"', _hex(abi.encodePacked(n.seller)),
            '","buyer":"', _hex(abi.encodePacked(n.buyer)),
            '","price":', _dec(n.price),
            ',"priceUnit":"0.01 HBAR","rulesHash":"', _hex(abi.encodePacked(keccak256(abi.encode(n.rules)))),
            '","grades":"', string(abi.encodePacked(n.sellerGrade, "/", n.buyerGrade)), '"}'
        );
    }

    function _dec(uint256 v) private pure returns (string memory) {
        if (v == 0) return "0";
        uint256 len;
        for (uint256 x = v; x != 0; x /= 10) len++;
        bytes memory b = new bytes(len);
        for (; v != 0; v /= 10) b[--len] = bytes1(uint8(48 + v % 10));
        return string(b);
    }

    function _hex(bytes memory b) private pure returns (string memory) {
        bytes16 h = "0123456789abcdef";
        bytes memory s = new bytes(2 + b.length * 2);
        (s[0], s[1]) = ("0", "x");
        for (uint256 i; i < b.length; i++) {
            s[2 + 2 * i] = h[uint8(b[i]) >> 4];
            s[3 + 2 * i] = h[uint8(b[i]) & 15];
        }
        return string(s);
    }
}
