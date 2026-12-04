// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC721Receiver {
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4);
}

/// Public negotiation rules plus sealed valuations (commit-reveal).
/// The referee (solver/judge operator) creates the negotiation and settles the outcome.
/// A deal mints a minimal ERC-721 "contract NFT" (tokenId = negotiation id) to the seller.
contract Mechanism {
    struct Rules {
        uint32 rounds;
        uint256 minPrice;
        uint256 maxPrice;
        uint256 step;
    }

    struct Offer {
        uint8 round;
        address bidder;
        uint256 price;
    }

    struct Negotiation {
        address referee;
        address seller;
        address buyer;
        Rules rules;
        bytes32 sellerCommit;
        bytes32 buyerCommit;
        bool settled;
        bool deal;
        uint256 price;
        bytes1 sellerGrade;
        bytes1 buyerGrade;
        bool sellerRevealed;
        bool buyerRevealed;
        uint256 sellerValue;
        uint256 buyerValue;
    }

    mapping(uint256 => Negotiation) internal negotiations;
    uint256 public count;

    string public constant name = "Arena Deal";
    string public constant symbol = "DEAL";
    mapping(uint256 => address) private _owners;
    mapping(address => uint256) public balanceOf;
    mapping(uint256 => address) public getApproved;
    mapping(address => mapping(address => bool)) public isApprovedForAll;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);
    event ApprovalForAll(address indexed owner, address indexed operator, bool approved);

    event Created(uint256 indexed id, address indexed seller, address indexed buyer, Rules rules);
    event Committed(uint256 indexed id, address indexed party, bytes32 commitment);
    event Bid(uint256 indexed id, uint8 round, address indexed bidder, uint256 price);
    event Settled(uint256 indexed id, bool deal, uint256 price, bytes1 sellerGrade, bytes1 buyerGrade);
    event RevenueReported(uint256 indexed id, uint256 amount, uint256 sellerShare, uint256 buyerShare);
    event Revealed(uint256 indexed id, address indexed party, uint256 value);

    function create(address seller, address buyer, Rules calldata rules) public returns (uint256 id) {
        require(rules.minPrice <= rules.maxPrice && rules.rounds > 0, "bad rules");
        id = ++count;
        Negotiation storage n = negotiations[id];
        (n.referee, n.seller, n.buyer, n.rules) = (msg.sender, seller, buyer, rules);
        emit Created(id, seller, buyer, rules);
    }

    /// create + both sealed envelopes in one tx (the referee seals for agent stand-ins)
    function open(address seller, address buyer, Rules calldata rules, bytes32 sellerCommit, bytes32 buyerCommit) external returns (uint256 id) {
        id = create(seller, buyer, rules);
        _commit(id, seller, sellerCommit);
        _commit(id, buyer, buyerCommit);
    }

    function get(uint256 id) external view returns (Negotiation memory) {
        return negotiations[id];
    }

    function commitment(uint256 value, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(value, salt));
    }

    function commit(uint256 id, bytes32 c) external {
        _commit(id, msg.sender, c);
    }

    function commitFor(uint256 id, address party, bytes32 c) external {
        require(msg.sender == negotiations[id].referee, "not referee");
        _commit(id, party, c);
    }

    function _commit(uint256 id, address party, bytes32 c) private {
        Negotiation storage n = negotiations[id];
        require(!n.settled, "settled");
        if (party == n.seller && n.sellerCommit == 0) n.sellerCommit = c;
        else if (party == n.buyer && n.buyerCommit == 0) n.buyerCommit = c;
        else revert(party == n.seller || party == n.buyer ? "committed" : "not a party");
        emit Committed(id, party, c);
    }

    /// one tx after bidding: the full bid transcript is logged, then the outcome and grades are stored
    function settle(uint256 id, bool deal, uint256 price, bytes1 sellerGrade, bytes1 buyerGrade, Offer[] calldata bids) external {
        Negotiation storage n = negotiations[id];
        require(msg.sender == n.referee, "not referee");
        require(!n.settled, "settled");
        require(n.sellerCommit != 0 && n.buyerCommit != 0, "missing commit");
        require(!deal || (price >= n.rules.minPrice && price <= n.rules.maxPrice), "price out of range");
        require(_isGrade(sellerGrade) && _isGrade(buyerGrade), "bad grade");
        (n.settled, n.deal, n.price, n.sellerGrade, n.buyerGrade) = (true, deal, deal ? price : 0, sellerGrade, buyerGrade);
        for (uint256 i; i < bids.length; i++) emit Bid(id, bids[i].round, bids[i].bidder, bids[i].price);
        emit Settled(id, deal, n.price, sellerGrade, buyerGrade);
        if (deal) {
            _owners[id] = n.seller;
            balanceOf[n.seller]++;
            emit Transfer(address(0), n.seller, id);
        }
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

    function reveal(uint256 id, uint256 value, bytes32 salt) external {
        Negotiation storage n = negotiations[id];
        require(n.settled, "not settled");
        bytes32 c = commitment(value, salt);
        if (msg.sender == n.seller) {
            require(!n.sellerRevealed && c == n.sellerCommit, "bad reveal");
            (n.sellerRevealed, n.sellerValue) = (true, value);
        } else if (msg.sender == n.buyer) {
            require(!n.buyerRevealed && c == n.buyerCommit, "bad reveal");
            (n.buyerRevealed, n.buyerValue) = (true, value);
        } else revert("not a party");
        emit Revealed(id, msg.sender, value);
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
            ',"rulesHash":"', _hex(abi.encodePacked(keccak256(abi.encode(n.rules)))),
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
